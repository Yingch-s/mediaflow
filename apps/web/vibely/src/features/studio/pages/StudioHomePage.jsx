import React, { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { IoVideocamOutline } from 'react-icons/io5'
import { request } from '@mediaflow/api'
import { useAuth } from '@/features/auth/hooks/useAuth.js'
import { StudioLayout } from '@/features/studio/components/StudioLayout.jsx'
import { DEFAULT_AVATAR_URL } from '@/features/profile/utils/avatarUrl.js'

const metrics = [
  ['works', '作品总数'],
  ['published', '已发布'],
  ['waitingForUpload', '待上传'],
  ['processing', '处理中'],
  ['processingFailed', '处理失败'],
  ['likes', '点赞'],
  ['bookmarks', '收藏'],
  ['comments', '评论'],
]
const countFormat = new Intl.NumberFormat('zh-CN')

function workStatus(work) {
  if (work.publishedAt) return '已发布'
  if (work.status === 'PENDING_UPLOAD') return '待上传'
  if (work.processing?.status === 'FAILED') return '处理失败'
  if (work.processing?.status === 'PROCESSING' || work.processing?.status === 'QUEUED') return '处理中'
  return '待发布'
}

export function StudioHomePage() {
  const { user, token } = useAuth()
  const [data, setData] = useState(null)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState(false)
  const [loadCount, setLoadCount] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    setBusy(true)
    setError(false)
    request('/videos/overview', { signal: controller.signal }, token)
      .then(value => { if (!controller.signal.aborted) setData(value) })
      .catch(() => { if (!controller.signal.aborted) setError(true) })
      .finally(() => { if (!controller.signal.aborted) setBusy(false) })
    return () => controller.abort()
  }, [token, loadCount])

  return (
    <StudioLayout active="home" hidePageHeader hideTopBrand>
      <div className="mx-auto max-w-5xl pb-8">
        <section className="mb-5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-4">
            <img src={user?.avatarUrl || DEFAULT_AVATAR_URL} alt=""
              className="h-14 w-14 shrink-0 rounded-full border border-zinc-700 object-cover sm:h-16 sm:w-16" />
            <div className="min-w-0">
              <h1 className="text-xl font-bold sm:text-2xl">创作概览</h1>
              <p className="truncate text-sm text-zinc-400">{user?.displayName || user?.username}</p>
            </div>
          </div>
          <Link to="/vibelystudio/upload" className="rounded-lg bg-[#fe2c55] px-4 py-2 text-sm font-semibold text-white">
            上传视频
          </Link>
        </section>

        {error && <p role="alert" className="mb-3 text-sm text-rose-500">暂时无法读取概览，请重试。</p>}
        <section aria-labelledby="studio-key-metrics" aria-busy={busy} className="overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950/50">
          <div className="flex items-center justify-between gap-3 border-b border-zinc-800 px-4 py-3 sm:px-5">
            <h2 id="studio-key-metrics" className="text-base font-bold">作品与互动</h2>
            <button type="button" className="rounded-md border border-zinc-700 px-3 py-1.5 text-sm disabled:opacity-50"
              onClick={() => setLoadCount(count => count + 1)} disabled={busy}>
              {busy ? '正在读取…' : '刷新'}
            </button>
          </div>
          {data && <dl className="grid grid-cols-2 gap-4 px-4 py-5 sm:grid-cols-4 sm:px-5">
            {metrics.map(([key, label]) => <div key={key} className="min-w-0">
              <dt className="text-sm text-zinc-400">{label}</dt>
              <dd data-metric={key} className="mt-1 text-xl font-semibold tabular-nums sm:text-2xl">
                {countFormat.format(data.totals[key])}
              </dd>
            </div>)}
          </dl>}
        </section>

        {data && <section aria-label="最近作品" className="mt-5 overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950/50">
          <div className="flex items-center justify-between gap-3 border-b border-zinc-800 px-4 py-3 sm:px-5">
            <h2 className="text-base font-bold">最近作品</h2>
            <Link className="text-sm font-semibold hover:underline" to="/vibelystudio/posts">全部作品</Link>
          </div>
          {data.recent.length === 0 ? <p className="px-4 py-5 text-sm text-zinc-400">上传第一条视频后会在这里显示。</p> :
            <ul className="divide-y divide-zinc-800">
              {data.recent.map(work => <li key={work.videoId} className="flex items-center gap-3 px-4 py-3 sm:px-5">
                <IoVideocamOutline className="shrink-0 text-xl text-zinc-500" aria-hidden />
                <span className="min-w-0 flex-1 break-words text-sm font-medium">{work.title}</span>
                <span className="shrink-0 text-xs text-zinc-400">{workStatus(work)}</span>
                <Link aria-label={'编辑 ' + work.title} to={'/vibelystudio/upload/post/' + work.videoId}
                  className="shrink-0 text-sm font-semibold hover:underline">编辑</Link>
              </li>)}
            </ul>}
        </section>}
      </div>
    </StudioLayout>
  )
}
