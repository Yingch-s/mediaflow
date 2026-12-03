import React, { useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { IoAddOutline, IoArrowBack, IoArrowForward, IoCloseOutline, IoImagesOutline } from 'react-icons/io5'
import { request } from '@mediaflow/api'
import { useAuth } from '@/features/auth/hooks/useAuth.js'
import { StudioLayout } from '@/features/studio/components/StudioLayout.jsx'
import { FeedPhotoCarousel } from '@/features/feed/components/FeedPhotoCarousel.jsx'
import { photoComposerPath, photoDraftPath, photoManifest, uploadPhoto, usePhotoGallery } from '@/mediaflow/photos.js'

const maxPhotos = 9
const maxBytes = 5 * 1024 * 1024
const allowedTypes = new Set(['image/jpeg', 'image/png'])
const card = 'rounded-xl border border-zinc-800 bg-zinc-950/50 p-4 sm:p-5'
const field = 'mt-1 w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2.5 text-base text-zinc-100'
const outline = 'rounded-lg border border-zinc-700 px-3 py-2 text-sm font-semibold disabled:opacity-50'
const primary = 'rounded-lg bg-[#fe2c55] px-4 py-2 text-sm font-semibold text-white disabled:opacity-50'
const validTag = /^[#＃]?[\p{L}\p{M}\p{N}_]{1,32}$/u

const saveErrors = {
  object_missing: '有图片尚未上传。请重新选择原图片，或完成上传后再试。',
  photo_mismatch: '上传图片与草稿不匹配，请使用原图片。',
  photo_invalid: '有图片无法解码或超出尺寸限制。请检查文件后新建图文。',
  photo_upload_failed: '图片直传失败，可以重试。',
  rate_limit_exceeded: '操作过于频繁，请稍后重试。',
}

function localPreviews(files) {
  return files.map(file => URL.createObjectURL(file))
}

export function PhotoComposerPage() {
  const { token } = useAuth()
  const [params, setParams] = useSearchParams()
  const work = params.get('work')
  const [draft, setDraft] = useState(null)
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [tagText, setTagText] = useState('')
  const [files, setFiles] = useState([])
  const [urls, setUrls] = useState([])
  const [loading, setLoading] = useState(Boolean(work))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [progress, setProgress] = useState(null)
  const [published, setPublished] = useState(false)
  const registered = useRef({ work: null, token })
  const attempt = useRef(null)
  const uploaded = useRef(new Set())
  const gallery = usePhotoGallery(draft?.status === 'UPLOADED' ? draft.videoId : null, token, true)
  const picker = useRef(null)

  useEffect(() => {
    if (work === registered.current.work && token === registered.current.token) return
    const controller = new AbortController()
    setDraft(null)
    setTitle('')
    setDescription('')
    setTagText('')
    setFiles([])
    setNotice('')
    setError('')
    setProgress(null)
    setPublished(false)
    uploaded.current.clear()
    attempt.current = null
    if (!work) {
      registered.current = { work, token }
      setLoading(false)
      return
    }

    setLoading(true)
    request(photoDraftPath(work), { signal: controller.signal }, token).then(value => {
      if (controller.signal.aborted) return
      registered.current = { work, token }
      setDraft(value)
      setTitle(value.title)
      setDescription(value.description)
      setTagText(value.tags.join(' '))
    }).catch(failure => {
      if (!controller.signal.aborted) setError(failure.status === 404 ? '找不到图文草稿。' : '暂时无法读取草稿。')
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false)
    })
    return () => controller.abort()
  }, [work, token])

  useEffect(() => {
    const next = localPreviews(files)
    setUrls(next)
    return () => { for (const url of next) URL.revokeObjectURL(url) }
  }, [files])

  const tags = tagText.split(/[\s,，、]+/u).filter(Boolean)
  const validMetadata = Array.from(title.trim()).length > 0 && Array.from(title.trim()).length <= 140
    && Array.from(description.trim()).length <= 1000 && tags.length <= 5 && tags.every(tag => validTag.test(tag))
  const valid = !loading && !busy && (!work || draft)
    && (draft ? (!files.length || files.length === draft.files.length) : validMetadata && files.length > 0)
  const count = draft?.files.length || files.length
  const preview = urls.length ? urls : gallery.images

  function choose(event) {
    const picked = Array.from(event.target.files || [])
    event.target.value = ''
    if (!picked.length) return
    const combined = draft ? picked : [...files, ...picked]
    if (combined.length > maxPhotos || (draft && combined.length !== draft.files.length)) {
      setError(draft ? '请一次选择草稿中的全部原图。' : '每条图文最多选择 9 张照片。')
      return
    }
    if (picked.some(file => !allowedTypes.has(file.type) || file.size < 1 || file.size > maxBytes)) {
      setError('请选择 JPEG 或 PNG 图片，每张不超过 5 MiB。')
      return
    }
    uploaded.current.clear()
    setFiles(combined)
    setError('')
  }

  function move(index, direction) {
    const next = index + direction
    if (next < 0 || next >= files.length) return
    setFiles(current => {
      const ordered = [...current]
      const file = ordered[index]
      ordered[index] = ordered[next]
      ordered[next] = file
      return ordered
    })
    setError('')
  }

  async function save(event) {
    event.preventDefault()
    if (!valid || published) return
    const publish = event.nativeEvent.submitter?.value === 'publish'
    setBusy(true)
    setError('')
    setNotice('')
    setProgress(null)
    try {
      let current = draft
      const manifest = []
      if (current?.status !== 'UPLOADED') {
        for (const file of files) manifest.push(await photoManifest(file))
        if (!current) {
          const payload = { title, description, tags, files: manifest }
          const fingerprint = JSON.stringify(payload)
          const key = attempt.current?.fingerprint === fingerprint ? attempt.current.key : crypto.randomUUID()
          attempt.current = { key, fingerprint }
          current = await request('/photos', { method: 'POST', key, body: payload }, token)
          registered.current = { work: current.videoId, token }
          setDraft(current)
          setParams({ work: current.videoId }, { replace: true })
        }
        if (manifest.length && current.files.some((file, index) =>
          file.sha256 !== manifest[index].sha256 || file.sizeBytes !== manifest[index].sizeBytes || file.mediaType !== manifest[index].mediaType)) {
          setError('图片或顺序与草稿不一致，请按原顺序选择图片。')
          return
        }
        if (files.length) {
          setProgress({ total: files.length, done: uploaded.current.size })
          const workers = await Promise.allSettled([0, 1].map(async lane => {
            for (let index = lane; index < files.length; index += 2) {
              if (uploaded.current.has(index)) continue
              await uploadPhoto(current.videoId, index + 1, files[index], token)
              uploaded.current.add(index)
              setProgress({ total: files.length, done: uploaded.current.size })
            }
          }))
          const failed = workers.find(worker => worker.status === 'rejected')
          if (failed) throw failed.reason
        }
        current = await request(photoDraftPath(current.videoId) + '/complete', { method: 'POST' }, token)
        setDraft(current)
        setFiles([])
      }
      if (publish) {
        await request('/videos/' + encodeURIComponent(current.videoId) + '/publication', { method: 'PUT' }, token)
        setNotice('图文已发布')
        setPublished(true)
      } else {
        setNotice('图文草稿已保存')
      }
    } catch (failure) {
      setError(saveErrors[failure.code || failure.message] || '暂时无法保存图文，可以重试。')
    } finally {
      setBusy(false)
    }
  }

  return <StudioLayout active="upload" hidePageHeader>
    <div className="mx-auto max-w-5xl pb-8">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-bold sm:text-2xl">上传图文</h1>
        <Link to="/vibelystudio/posts" className="text-sm font-semibold hover:underline">我的作品</Link>
      </div>
      {loading && <p role="status" className="text-sm text-zinc-400">正在读取草稿…</p>}
      {error && <p role="alert" className="mb-3 text-sm text-rose-600">{error}</p>}
      {!loading && (!work || draft) && <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(280px,340px)]">
        <form onSubmit={save} className={card + ' space-y-4'}>
          <div>
            <label htmlFor="photo-title" className="block text-sm font-semibold">图文标题</label>
            <input id="photo-title" value={title} maxLength={280} disabled={busy || Boolean(draft)}
              onChange={event => setTitle(event.target.value)} className={field} />
          </div>
          <div>
            <label htmlFor="photo-description" className="block text-sm font-semibold">作品说明</label>
            <textarea id="photo-description" rows={4} value={description} maxLength={2000} disabled={busy || Boolean(draft)}
              onChange={event => setDescription(event.target.value)} className={field} />
          </div>
          <div>
            <label htmlFor="photo-tags" className="block text-sm font-semibold">话题</label>
            <input id="photo-tags" value={tagText} disabled={busy || Boolean(draft)} onChange={event => setTagText(event.target.value)}
              className={field} placeholder="最多 5 个，用空格分隔" />
          </div>
          <section aria-label="图片顺序">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold">图片 {count} / 9</h2>
              {draft?.status !== 'UPLOADED' && <button type="button" disabled={busy} className={outline}
                onClick={() => picker.current?.click()}>
                <IoAddOutline className="mr-1 inline text-base" aria-hidden />{draft ? '重新选择原图' : '添加图片'}
              </button>}
              <label htmlFor="photo-file" className="sr-only">选择图片</label>
              <input ref={picker} id="photo-file" className="sr-only" type="file" accept="image/jpeg,image/png"
                multiple disabled={busy || draft?.status === 'UPLOADED'} onChange={choose} />
            </div>
            {files.length ? <ol className="mt-2 space-y-1">
              {files.map((file, index) => <li key={index} className="flex min-w-0 items-center gap-2 rounded-md border border-zinc-800 p-2">
                <img src={urls[index]} alt="" className="size-10 shrink-0 rounded object-cover" />
                <span className="min-w-0 flex-1 truncate text-xs" title={file.name}>{index + 1}. {file.name}</span>
                <button type="button" className="p-1 disabled:opacity-30" disabled={busy || index === 0}
                  aria-label={'将第 ' + (index + 1) + ' 张向前移动'} onClick={() => move(index, -1)}><IoArrowBack /></button>
                <button type="button" className="p-1 disabled:opacity-30" disabled={busy || index === files.length - 1}
                  aria-label={'将第 ' + (index + 1) + ' 张向后移动'} onClick={() => move(index, 1)}><IoArrowForward /></button>
                {!draft && <button type="button" className="p-1" disabled={busy} aria-label={'移除第 ' + (index + 1) + ' 张'}
                  onClick={() => setFiles(current => current.filter((_, i) => i !== index))}><IoCloseOutline /></button>}
              </li>)}
            </ol> : <p className="mt-2 text-xs text-zinc-400">
              {draft?.status === 'UPLOADED' ? '图片已确认，预览按已保存的顺序显示。'
                : draft ? '可直接确认已传图片。缺少图片时，按原顺序重新选择。'
                : 'JPEG 或 PNG，每张最多 5 MiB。第一张用作封面。'}
            </p>}
          </section>
          {progress && busy && <div className="space-y-1 text-xs">
            <progress className="w-full accent-[#fe2c55]" aria-label="图片上传进度" max={progress.total} value={progress.done} />
            <p>{progress.done === progress.total ? '正在核验图片…' : '已上传 ' + progress.done + ' / ' + progress.total}</p>
          </div>}
          {notice && <p role="status" className="text-sm text-emerald-600">{notice}</p>}
          <div className="flex flex-wrap items-center gap-2">
            <button type="submit" value="publish" className={primary} disabled={!valid || published}>发布图文</button>
            {!published && <button type="submit" value="draft" className={outline} disabled={!valid || draft?.status === 'UPLOADED'}>保存草稿</button>}
            {draft?.status === 'UPLOADED' && <Link className={outline} to={'/vibelystudio/upload/post/' + draft.videoId}>编辑资料</Link>}
            {published && <Link className={outline} to={'/watch/' + draft.videoId}>查看图文</Link>}
            {draft && !busy && <Link to={photoComposerPath} className="px-2 text-sm font-semibold hover:underline">新建图文</Link>}
          </div>
        </form>
        <aside className={card} aria-label="图文预览">
          <h2 className="text-sm font-semibold">图文预览</h2>
          <div className="vibely-keep-dark mx-auto mt-3 aspect-9/16 max-h-[60vh] overflow-hidden rounded-xl bg-black text-white">
            {preview.length ? <FeedPhotoCarousel urls={preview} title={title} active={false} /> :
              <div className="grid h-full content-center justify-items-center gap-2 px-4 text-center text-sm">
                <IoImagesOutline className="text-3xl" aria-hidden />
                {gallery.error || (draft?.status === 'UPLOADED' ? '正在加载预览…' : '选择图片以预览')}
                {gallery.error && <button type="button" onClick={gallery.retry} className={outline}>重新加载</button>}
              </div>}
          </div>
          {title && <p className="mt-3 break-words text-sm font-semibold">{title}</p>}
        </aside>
      </div>}
    </div>
  </StudioLayout>
}
