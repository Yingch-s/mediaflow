import React, { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { IoChevronBack } from 'react-icons/io5'
import { request } from '@mediaflow/api'
import { useAuth } from '@/features/auth/hooks/useAuth.js'
import { StudioLayout } from '@/features/studio/components/StudioLayout.jsx'
import { FeedPhotoCarousel } from '@/features/feed/components/FeedPhotoCarousel.jsx'
import { usePhotoGallery } from '@/mediaflow/photos.js'

const fieldClass = 'mt-1 w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2.5 text-base text-zinc-100 focus:outline-2 focus:outline-rose-500'
const panelClass = 'rounded-xl border border-zinc-800 bg-zinc-950/50 p-4 sm:p-5'

function draftOf(video) {
  return { title: video.title, description: video.description, tags: video.tags.join(' ') }
}

export function StudioEditPostPage() {
  const { publicId } = useParams()
  const { token } = useAuth()
  return <StudioEditor key={publicId} id={publicId} token={token} />
}

function StudioEditor({ id, token }) {
  const base = '/videos/' + encodeURIComponent(id)
  const [video, setVideo] = useState(null)
  const [draft, setDraft] = useState(null)
  const [reload, setReload] = useState(0)
  const [loadError, setLoadError] = useState('')
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [saved, setSaved] = useState(false)
  const [preview, setPreview] = useState(null)
  const [previewError, setPreviewError] = useState(false)
  const [previewReload, setPreviewReload] = useState(0)
  const confirmed = video?.status === 'UPLOADED'
  const isPhoto = video?.mediaKind === 'PHOTO'
  const photoGallery = usePhotoGallery(confirmed && isPhoto ? id : null, token, true)

  useEffect(() => {
    const controller = new AbortController()
    setVideo(null)
    setLoadError('')
    setSaved(false)
    setSaveError('')
    request(base + '/metadata', { signal: controller.signal }, token)
      .then(value => {
        if (controller.signal.aborted) return
        setVideo(value)
        setDraft(draftOf(value))
      })
      .catch(error => {
        if (!controller.signal.aborted) setLoadError(error.status === 404 ? '找不到该作品。' : '暂时无法读取作品。')
      })
    return () => controller.abort()
  }, [base, token, reload])

  useEffect(() => {
    if (!confirmed || isPhoto) return
    const controller = new AbortController()
    setPreview(null)
    setPreviewError(false)
    request(base + '/preview', { signal: controller.signal }, token)
      .then(setPreview)
      .catch(() => { if (!controller.signal.aborted) setPreviewError(true) })
    return () => controller.abort()
  }, [base, token, confirmed, isPhoto, previewReload])

  const tags = draft?.tags.split(/[\s,，、]+/u).filter(Boolean) ?? []
  const titleLength = Array.from(draft?.title.trim() ?? '').length
  const descriptionLength = Array.from(draft?.description.trim() ?? '').length
  const valid = titleLength > 0 && titleLength <= 140 && descriptionLength <= 1000 && tags.length <= 5
    && tags.every(tag => /^[#＃]?[\p{L}\p{M}\p{N}_]{1,32}$/u.test(tag))
  const dirty = video && (draft.title !== video.title || draft.description !== video.description || draft.tags !== video.tags.join(' '))

  function change(field, value) {
    setDraft(current => ({ ...current, [field]: value }))
    setSaved(false)
    if (saveError !== 'conflict') setSaveError('')
  }

  async function save(event) {
    event.preventDefault()
    if (!video || !dirty || !valid || saving) return
    setSaving(true)
    setSaveError('')
    setSaved(false)
    try {
      const result = await request(base + '/metadata', {
        method: 'PUT',
        body: { title: draft.title, description: draft.description, tags, revision: video.revision },
      }, token)
      setVideo(result)
      setDraft(draftOf(result))
      setSaved(true)
    } catch (error) {
      setSaveError(error.code === 'metadata_changed' ? 'conflict' : error.status === 400 ? 'invalid' : 'failed')
    } finally {
      setSaving(false)
    }
  }

  return (
    <StudioLayout active="posts" hidePageHeader>
      <div className="mx-auto max-w-5xl pb-8">
        <Link className="mb-3 inline-flex items-center gap-1 text-sm font-semibold hover:underline" to="/vibelystudio/posts">
          <IoChevronBack aria-hidden />我的作品
        </Link>
        <div className="mb-4 flex items-center justify-between gap-3">
          <h1 className="text-xl font-bold sm:text-2xl">编辑作品</h1>
          {video?.publishedAt && <Link to={'/watch/' + id} className="text-sm font-semibold hover:underline">查看已发布作品</Link>}
        </div>
        {loadError ? <div className={panelClass}>
          <p role="alert" className="text-sm text-rose-500">{loadError}</p>
          <button type="button" onClick={() => setReload(value => value + 1)} className="mt-2 text-sm font-semibold underline">重试</button>
        </div> : !video ? <p role="status" className="text-sm text-zinc-400">正在读取作品…</p> : (
          <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(260px,320px)]">
            <form onSubmit={save} className={panelClass + ' space-y-4'}>
              <div>
                <label htmlFor="studio-title" className="block text-sm font-semibold">标题</label>
                <input id="studio-title" className={fieldClass} value={draft.title} onChange={event => change('title', event.target.value)}
                  disabled={saving} required aria-describedby="studio-title-limit" />
                <p id="studio-title-limit" className="mt-1 text-xs text-zinc-400">{titleLength} / 140</p>
              </div>
              <div>
                <label htmlFor="studio-description" className="block text-sm font-semibold">作品说明</label>
                <textarea id="studio-description" className={fieldClass} rows={5} value={draft.description}
                  onChange={event => change('description', event.target.value)} disabled={saving} aria-describedby="studio-description-limit" />
                <p id="studio-description-limit" className="mt-1 text-xs text-zinc-400">{descriptionLength} / 1000</p>
              </div>
              <div>
                <label htmlFor="studio-tags" className="block text-sm font-semibold">话题</label>
                <input id="studio-tags" className={fieldClass} value={draft.tags} onChange={event => change('tags', event.target.value)}
                  disabled={saving} aria-describedby="studio-tags-limit" />
                <p id="studio-tags-limit" className="mt-1 text-xs text-zinc-400">最多 5 个，用空格或逗号分隔。每个最多 32 个字母、数字或下划线。</p>
              </div>
              {saveError && <div role="alert" className="text-sm text-rose-500">
                {saveError === 'conflict' ? <>
                  作品已在其他窗口更新。可先复制本次改动，再加载已保存版本。
                  <button type="button" onClick={() => setReload(value => value + 1)}
                    className="mt-2 block font-semibold underline">加载已保存版本</button>
                </> : saveError === 'invalid' ? '请检查标题、说明和话题的长度及格式。' : '暂时无法保存，可以重试。'}
              </div>}
              {saved && <p role="status" className="text-sm text-emerald-600">已保存</p>}
              <button type="submit" disabled={!dirty || !valid || saving || saveError === 'conflict'}
                className="rounded-lg bg-[#fe2c55] px-5 py-2.5 text-sm font-semibold text-white disabled:opacity-50">
                {saving ? '正在保存…' : '保存更改'}
              </button>
            </form>
            <aside className={panelClass} aria-label="作品预览">
              <h2 className="text-base font-bold">作品预览</h2>
              <div className="vibely-keep-dark mx-auto mt-3 flex aspect-9/16 max-h-[60vh] max-w-full items-center justify-center overflow-hidden rounded-xl bg-black text-center text-white">
                {isPhoto ? (photoGallery.images.length
                  ? <FeedPhotoCarousel urls={photoGallery.images} resetKey={id} title={draft.title} active={false} />
                  : <span className="px-4 text-sm">{photoGallery.error || (confirmed ? '正在载入图片…' : '完成上传后可预览')}</span>)
                  : preview && !previewError ? <video src={preview.playbackUrl} controls playsInline preload="metadata"
                  className="h-full w-full object-contain" onError={() => setPreviewError(true)} />
                  : <span className="px-4 text-sm">{!confirmed ? '完成上传后可预览' : previewError ? '暂时无法播放' : '正在载入视频…'}</span>}
              </div>
              {(isPhoto ? photoGallery.error : previewError) && <button type="button"
                onClick={isPhoto ? photoGallery.retry : () => setPreviewReload(value => value + 1)}
                className="mt-3 text-sm font-semibold underline">重新加载预览</button>}
              {draft.title && <p className="mt-3 break-words text-sm font-semibold">{draft.title}</p>}
            </aside>
          </div>
        )}
      </div>
    </StudioLayout>
  )
}
