import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Link, useLocation, useSearchParams } from 'react-router-dom'
import { CircleAlert, CircleCheck, Film, FolderOpen, RefreshCw, UploadCloud, X } from 'lucide-react'
import { ApiError, type MediaJobStatus, type Video, type VideoListItem, type VideoPage } from './api'
import { useAuth } from './auth'
import { newAttempt, uploadErrorMessage, uploadVideo, validateFile, type UploadStage } from './upload'

function Notice({ children }: { children: ReactNode }) {
  return <div className="notice" role="alert"><CircleAlert size={18} /><span>{children}</span></div>
}

const stageLabels: Record<UploadStage, string> = {
  preparing: '正在准备上传',
  transferring: '正在直传',
  confirming: '正在确认上传',
}

function formatSize(bytes: number) {
  return bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KiB` : `${(bytes / 1024 / 1024).toFixed(1)} MiB`
}

export function UploadRoute() {
  const [search, setSearch] = useSearchParams()
  const location = useLocation()
  const anchored = useRef<{ id: string; key: string } | null>(null)
  const videoId = search.get('video') ?? undefined
  const current = anchored.current
  const sameForm = current && videoId === current.id && location.state?.uploadFormKey === current.key
  function rememberDraft(id: string) {
    anchored.current = { id, key: location.key }
    setSearch((previous) => {
      const next = new URLSearchParams(previous)
      next.set('video', id)
      return next
    }, { replace: true, state: { uploadFormKey: location.key } })
  }
  return <UploadPage key={sameForm ? current.key : videoId ?? location.key}
    videoId={sameForm ? undefined : videoId} onDraftRegistered={rememberDraft} />
}

function UploadPage({ videoId, onDraftRegistered }: { videoId?: string; onDraftRegistered: (id: string) => void }) {
  const { api } = useAuth()
  const [title, setTitle] = useState('')
  const [tagInput, setTagInput] = useState('')
  const [file, setFile] = useState<File>()
  const [preview, setPreview] = useState('')
  const [previewError, setPreviewError] = useState(false)
  const [loadState, setLoadState] = useState<'ready' | 'loading' | 'unavailable'>(videoId ? 'loading' : 'ready')
  const [stage, setStage] = useState<UploadStage>()
  const [percent, setPercent] = useState(0)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(false)
  const [discardId, setDiscardId] = useState<string>()
  const [complete, setComplete] = useState(false)
  const [dragging, setDragging] = useState(false)
  const attempt = useRef<ReturnType<typeof newAttempt> | null>(null)
  const active = useRef<AbortController | null>(null)
  const picker = useRef<HTMLInputElement>(null)
  const registrationDraft = useRef('')
  const tags = tagInput.split(/[,，\s]+/).filter(Boolean)
    .map((tag) => tag.toLowerCase().normalize('NFC'))
  const metadata = { title: title.trim(), tags: [...new Set(tags)].sort() }
  const draftKey = JSON.stringify(metadata)
  const registered = Boolean(videoId || attempt.current?.videoId)

  useEffect(() => {
    if (!videoId) return
    const controller = new AbortController()
    api<Video>(`/videos/${encodeURIComponent(videoId)}`, { signal: controller.signal }).then((video) => {
      setTitle(video.title)
      setTagInput((video.tags ?? []).join(' '))
      if (video.status === 'UPLOADED') setComplete(true)
      setLoadState('ready')
    }).catch((failure) => {
      if (controller.signal.aborted) return
      setLoadState('unavailable')
      setError(uploadErrorMessage(failure))
    })
    return () => controller.abort()
  }, [api, videoId])

  useEffect(() => {
    if (!file) {
      setPreview('')
      return
    }
    const url = URL.createObjectURL(file)
    setPreviewError(false)
    setPreview(url)
    return () => URL.revokeObjectURL(url)
  }, [file])

  useEffect(() => () => active.current?.abort(), [])

  function selectFile(selected: File) {
    if (active.current || complete || loadState !== 'ready') return
    const invalid = validateFile(selected)
    if (invalid) {
      setError(invalid)
      return
    }
    const previous = attempt.current
    attempt.current = newAttempt(previous?.videoId ?? videoId)
    if (previous && !previous.videoId && registrationDraft.current === draftKey) {
      attempt.current.registrationKey = previous.registrationKey
    }
    setRetry(false)
    setDiscardId(undefined)
    setError('')
    setPercent(0)
    setFile(selected)
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!file || !title.trim() || active.current || complete) return
    const controller = new AbortController()
    active.current = controller
    if (!attempt.current || (!attempt.current.videoId && registrationDraft.current && registrationDraft.current !== draftKey)) {
      attempt.current = newAttempt(videoId)
    }
    registrationDraft.current = draftKey
    setError('')
    setDiscardId(undefined)
    try {
      await uploadVideo(api, attempt.current, file, metadata, setStage, setPercent, controller.signal, onDraftRegistered)
      if (!controller.signal.aborted) setComplete(true)
    } catch (failure) {
      if (!controller.signal.aborted) {
        setError(uploadErrorMessage(failure))
        if (failure instanceof ApiError && failure.code === 'multipart_file_mismatch' && attempt.current.videoId) {
          const current = await api<{ uploadId: string }>(`/videos/${attempt.current.videoId}/multipart-upload`,
            { signal: controller.signal }).catch(() => null)
          if (current && !controller.signal.aborted) setDiscardId(current.uploadId)
        }
        setRetry(true)
      }
    } finally {
      active.current = null
      if (!controller.signal.aborted) setStage(undefined)
    }
  }

  async function clearParts() {
    const id = attempt.current?.videoId
    if (!id || !discardId || active.current) return
    const controller = new AbortController()
    active.current = controller
    setStage('preparing')
    try {
      await api(`/videos/${id}/multipart-upload/${discardId}`, { method: 'DELETE', signal: controller.signal })
      setDiscardId(undefined)
      setError('')
      setRetry(false)
      setPercent(0)
    } catch (failure) {
      if (!controller.signal.aborted) setError(uploadErrorMessage(failure))
    } finally {
      active.current = null
      if (!controller.signal.aborted) setStage(undefined)
    }
  }

  const disabled = Boolean(stage) || loadState !== 'ready' || complete
  return <>
    <header className="page-heading">
      <h1>{videoId ? '继续上传' : '上传视频'}</h1>
      <p>选择 MP4 文件并填写作品标题，确认后可在我的作品中查看。</p>
    </header>
    <div className="upload-grid">
      <form className="card upload-card" onSubmit={submit}>
        <div className="card-heading"><span className="section-icon"><UploadCloud size={20} /></span>
          <h2>视频文件</h2>
        </div>
        <input className="visually-hidden" ref={picker} aria-label="选择 MP4 文件" type="file"
          accept=".mp4,video/mp4" disabled={disabled} onChange={(event) => {
            const selected = event.target.files?.[0]
            if (selected) selectFile(selected)
            event.target.value = ''
          }} />
        <div className={`dropzone${dragging ? ' dragging' : ''}`}
          onDragOver={(event) => { event.preventDefault(); if (!disabled) setDragging(true) }}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => {
            event.preventDefault()
            setDragging(false)
            const selected = event.dataTransfer.files[0]
            if (!disabled && selected) selectFile(selected)
          }}>
          {file ? <div className="file-row">
            <span className="file-icon"><Film size={22} /></span>
            <div className="file-description"><strong>{file.name}</strong><small>{formatSize(file.size)}</small></div>
            <button type="button" className="icon-button" aria-label="移除文件" disabled={disabled} onClick={() => {
              setFile(undefined); setError(''); setPercent(0); setRetry(false); setDiscardId(undefined)
            }}><X size={19} /></button>
          </div> : <>
            <span className="drop-icon"><UploadCloud size={30} strokeWidth={1.6} /></span>
            <strong>拖放 MP4 文件到这里</strong>
            <p>单个文件最大 512 MiB，超过 32 MiB 支持续传</p>
          </>}
          <button className="button secondary" type="button" onClick={() => picker.current?.click()} disabled={disabled}>
            {file ? '更换文件' : '选择文件'}
          </button>
        </div>
        <label className="title-field">作品标题
          <input name="title" value={title} onChange={(event) => setTitle(event.target.value)} readOnly={registered}
            disabled={disabled} placeholder="输入作品标题" required maxLength={140} />
        </label>
        <label className="title-field">话题标签（可选）
          <input name="tags" value={tagInput} onChange={(event) => setTagInput(event.target.value)} readOnly={registered}
            disabled={disabled} placeholder="最多 5 个，用空格分隔" maxLength={340} />
        </label>
        {stage && <div className="progress-block" aria-live="polite" data-testid="upload-progress" data-stage={stage}>
          <span>{stageLabels[stage]}</span><strong>{percent}%</strong>
          <progress aria-label="视频上传进度" max={100} value={percent} />
        </div>}
        {error && <Notice>{error}</Notice>}
        {complete && <div className="success-state" role="status"><CircleCheck size={21} />已确认上传</div>}
        <div className="upload-actions">
          {complete ? <Link className="button primary" to="/vibelystudio/posts">查看我的作品</Link>
            : <button className="button primary" type="submit"
                disabled={disabled || !file || !title.trim()}>
                {stage ? stageLabels[stage] : retry ? '重试' : '开始上传'}
              </button>}
          {discardId && <button className="button secondary" type="button" disabled={disabled}
            onClick={() => void clearParts()}>清除已上传分片</button>}
          {loadState === 'loading' && <span role="status">正在读取作品…</span>}
          {loadState === 'unavailable' && <Link to="/vibelystudio/posts">返回我的作品</Link>}
        </div>
      </form>
      <section className="card preview-card" aria-labelledby="preview-heading">
        <div className="card-heading"><span className="section-icon"><Film size={19} /></span>
          <h2 id="preview-heading">本地预览</h2>
        </div>
        <div className="preview-stage">
          {preview && !previewError ? <video key={preview} src={preview} controls preload="metadata" playsInline
            aria-label="本地视频预览" onError={() => setPreviewError(true)} />
            : <div className="preview-empty"><Film size={36} strokeWidth={1.25} />
              <span>{previewError ? '浏览器暂时无法预览此文件' : '选择文件后预览'}</span></div>}
        </div>
      </section>
    </div>
  </>
}

export function WorksPage() {
  const { api } = useAuth()
  const [items, setItems] = useState<VideoListItem[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [loaded, setLoaded] = useState(false)
  const [publicationError, setPublicationError] = useState('')
  const [updating, setUpdating] = useState<string>()
  const active = useRef<AbortController | null>(null)
  const pendingJobs = items.filter(({ processing }) => processing?.status === 'QUEUED'
    || processing?.status === 'PROCESSING').map(({ videoId }) => videoId).join(',')

  function load(after: string | null = null) {
    active.current?.abort()
    const controller = new AbortController()
    active.current = controller
    setBusy(true)
    setError('')
    const query = new URLSearchParams({ limit: '20' })
    if (after) query.set('cursor', after)
    api<VideoPage>(`/videos?${query}`, { signal: controller.signal }).then((result) => {
      setItems((previous) => after ? [...previous, ...result.items] : result.items)
      setCursor(result.nextCursor)
      setLoaded(true)
    }).catch(() => {
      if (!controller.signal.aborted) setError('暂时无法读取作品，请重试。')
    }).finally(() => {
      if (!controller.signal.aborted) setBusy(false)
    })
  }

  useEffect(() => {
    load()
    return () => active.current?.abort()
  }, [api])

  useEffect(() => {
    if (!pendingJobs) return
    const controller = new AbortController()
    let timer: number
    async function refresh() {
      const results = await Promise.all(pendingJobs.split(',').map(async (id) => {
        const result = await api<MediaJobStatus>(`/videos/${id}/processing`, { signal: controller.signal })
          .catch(() => null)
        return [id, result] as const
      }))
      if (controller.signal.aborted) return
      const updates = new Map(results)
      setItems((previous) => previous.map((item) => {
        const update = updates.get(item.videoId)
        if (!update || !item.processing) return item
        const newer = Date.parse(update.queuedAt) > Date.parse(item.processing.queuedAt)
        return newer || update.jobId === item.processing.jobId ? { ...item, processing: update } : item
      }))
      timer = window.setTimeout(refresh, 2000)
    }
    timer = window.setTimeout(refresh, 1200)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [api, pendingJobs])

  async function changePublication(item: VideoListItem) {
    setPublicationError('')
    setUpdating(item.videoId)
    try {
      const result = await api<{ publishedAt: string | null }>(`/videos/${item.videoId}/publication`, {
        method: item.publishedAt ? 'DELETE' : 'PUT',
      })
      setItems((previous) => previous.map((video) => video.videoId === item.videoId
        ? { ...video, publishedAt: result.publishedAt } : video))
    } catch (error) {
      setPublicationError(error instanceof ApiError && error.code === 'work_removed'
        ? '作品已被管理员下架，恢复后可重新发布。' : '暂时无法更改发布状态，请重试。')
    } finally {
      setUpdating(undefined)
    }
  }

  async function retryProcessing(videoId: string) {
    setPublicationError('')
    setUpdating(videoId)
    try {
      const result = await api<MediaJobStatus>(`/videos/${videoId}/processing/retry`, { method: 'POST' })
      setItems((previous) => previous.map((item) => item.videoId === videoId ? { ...item, processing: result } : item))
    } catch {
      setPublicationError('暂时无法重试视频处理。')
    } finally {
      setUpdating(undefined)
    }
  }

  return <>
    <header className="page-heading split-heading">
      <div><h1>我的作品</h1><p>编辑作品、继续未完成的上传，或更改发布状态。</p></div>
      <div className="works-upload-actions">
        <Link className="button secondary" to="/vibelystudio/upload/post/photo">上传图文</Link>
        <Link className="button primary" to="/vibelystudio/upload"><UploadCloud size={18} />上传视频</Link>
      </div>
    </header>
    <section className="card works-card" aria-label="作品列表">
      {publicationError && <div className="works-feedback"><Notice>{publicationError}</Notice></div>}
      {error && <div className="works-feedback"><Notice>{error}</Notice>
        <button className="button secondary" type="button" onClick={() => load()}><RefreshCw size={16} />重试</button>
      </div>}
      {busy && !loaded && <div className="works-empty" role="status">正在读取作品…</div>}
      {loaded && items.length === 0 && <div className="works-empty">
        <span className="section-icon"><FolderOpen size={26} /></span><h2>还没有作品</h2>
        <Link className="button secondary" to="/vibelystudio/upload">上传第一个视频</Link>
      </div>}
      {items.length > 0 && <>
        <div className="works-table-container"><table className="works-table">
          <thead><tr><th>作品</th><th>状态</th><th>创建时间</th><th><span className="visually-hidden">操作</span></th></tr></thead>
          <tbody>{items.map((item) => <tr key={item.videoId}>
            <td><div className="work-title"><span className="file-icon"><Film size={18} /></span>
              <strong>{item.title}</strong>{item.mediaKind === 'PHOTO' && <span className="status-pill">图文</span>}</div></td>
            <td><span className={`status-pill ${item.status === 'UPLOADED' ? 'uploaded' : 'pending'}`}>
              {item.removedAt ? '管理员已下架' : item.publishedAt ? '已发布' : item.status === 'UPLOADED' ? '已确认上传' : '待上传'}
            </span>
              {item.processing && <div className="processing-state" data-status={item.processing.status}>
                {processingLabel(item.processing)}
              </div>}
            </td>
            <td>{item.createdAt ? new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })
              .format(new Date(item.createdAt)) : '—'}</td>
            <td><Link className="button secondary" to={`/vibelystudio/upload/post/${item.videoId}`}>编辑</Link>
              {item.status === 'UPLOADED' && <Link className="button secondary"
                to={`/vibelystudio/comment/${item.videoId}`}>评论</Link>}
              {item.status === 'UPLOADED' && <Link className="button secondary"
                to={`/vibelystudio/analytics/${item.videoId}`}>分析</Link>}
              {item.status === 'PENDING_UPLOAD'
              ? <Link to={item.mediaKind === 'PHOTO' ? `/vibelystudio/upload/post/photo?work=${item.videoId}`
                : `/vibelystudio/upload?video=${item.videoId}`}>继续上传</Link>
              : <>
                {item.processing?.status === 'FAILED' && <button type="button" className="button secondary"
                  disabled={Boolean(updating)} onClick={() => void retryProcessing(item.videoId)}>重试处理</button>}
                {!item.removedAt && (item.publishedAt || !item.processing || item.processing.status === 'READY') &&
                  <button type="button" className="button secondary" disabled={Boolean(updating)}
                    onClick={() => void changePublication(item)}>
                    {updating === item.videoId ? '处理中…' : item.publishedAt ? '撤回' : '发布'}
                  </button>}
              </>}
            </td>
          </tr>)}</tbody>
        </table></div>
        {cursor && <div className="load-more"><button type="button" className="button secondary" disabled={busy}
          onClick={() => load(cursor)}>{busy ? '正在加载…' : '加载更多'}</button></div>}
      </>}
    </section>
  </>
}

function processingLabel(job: MediaJobStatus) {
  switch (job.status) {
    case 'QUEUED': return '等待视频处理'
    case 'PROCESSING': return `视频处理中 ${job.progress}%`
    case 'READY': return '视频处理完成'
    case 'FAILED': {
      const reasons: Record<string, string> = {
        invalid_media: '无法读取 MP4 的视频轨',
        source_missing: '找不到上传的源文件',
        media_limit: '时长超过 5 分钟或画面尺寸超过处理上限',
        transcode_failed: '转码失败',
        transcode_timeout: '处理超时',
      }
      return `处理失败 · ${reasons[job.errorCode ?? ''] ?? '请重试'}`
    }
  }
}

