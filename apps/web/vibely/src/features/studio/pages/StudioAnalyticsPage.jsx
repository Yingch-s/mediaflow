import React, { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { IoChevronBack } from 'react-icons/io5'
import { useAuth } from '@/features/auth/hooks/useAuth.js'
import { apiClient } from '@/shared/api/client.js'
import { StudioLayout } from '@/features/studio/components/StudioLayout.jsx'
import { StudioTrendChart } from '@/features/studio/components/StudioTrendChart.jsx'

const panel = 'rounded-xl border border-zinc-800 bg-zinc-950/50 p-4 sm:p-5'
const counts = new Intl.NumberFormat('zh-CN')
const periods = [7, 28, 60, 90]
const tabs = [['overview', '概览'], ['content', '内容'], ['audience', '观众'], ['followers', '粉丝']]
const metrics = [
  ['plays', '有效播放'], ['watchedMs', '观看时长'], ['completed', '完播次数'],
  ['likes', '点赞'], ['bookmarks', '收藏'], ['comments', '评论'], ['shares', '分享'],
]
const sources = { foryou: '首页 Feed', following: '关注', friends: '好友', profile: '作者主页', search: '搜索',
  explore: '发现', topic: '话题', share: '站内分享', direct: '直接打开作品', other: '其他入口' }
const audience = { guest: '访客', follower: '粉丝', other: '登录的非粉丝' }

function duration(ms) {
  if (!ms) return '0 秒'
  const seconds = ms / 1000
  if (seconds < 60) return counts.format(Math.round(seconds * 10) / 10) + ' 秒'
  if (seconds < 3600) return Math.floor(seconds / 60) + ' 分 ' + Math.floor(seconds % 60) + ' 秒'
  return Math.floor(seconds / 3600) + ' 小时 ' + Math.floor(seconds % 3600 / 60) + ' 分'
}

function formatMetric(key, value) {
  return key === 'watchedMs' ? duration(value) : counts.format(value)
}

function Distribution({ title, data, labels, empty }) {
  const entries = Object.entries(data).sort((a, b) => b[1] - a[1])
  const total = entries.reduce((sum, [, value]) => sum + value, 0)
  return <section className={panel}>
    <h2 className="text-base font-bold">{title}</h2>
    {total === 0 ? <p className="mt-3 text-sm text-zinc-500">{empty}</p> :
      <ul className="mt-4 space-y-3">
        {entries.map(([key, number]) => <li key={key} className="space-y-1 text-sm">
          <div className="flex justify-between gap-2">
            <span>{labels[key] || key}</span><span className="tabular-nums">{counts.format(number)}</span>
          </div>
          <div aria-hidden className="h-1.5 overflow-hidden rounded-full bg-zinc-800">
            <div className="h-full rounded-full bg-[#fe2c55]" style={{ width: ((number / total) * 100) + '%' }} />
          </div>
        </li>)}
      </ul>}
  </section>
}

function TopWorks({ works, days }) {
  return <section className={panel} aria-label="作品分析列表">
    <h2 className="text-base font-bold">本期作品</h2>
    {works.length ? <ul className="mt-2">
      {works.map(work => <li key={work.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 py-3 last:border-b-0">
        <div className="min-w-0">
          <Link to={'/vibelystudio/analytics/' + work.id + '?days=' + days} className="break-words font-semibold hover:underline">{work.title}</Link>
          {!work.published && <span className="ml-2 text-xs text-zinc-500">未发布</span>}
        </div>
        <div className="flex flex-wrap gap-x-3 text-xs text-zinc-400">
          <span>{work.mediaKind === 'PHOTO' ? '图文' : counts.format(work.stats.plays) + ' 次播放'}</span>
          <span>{counts.format(work.stats.likes)} 个赞</span>
          <span>{counts.format(work.stats.comments)} 条评论</span>
        </div>
      </li>)}
    </ul> : <p className="mt-3 text-sm text-zinc-500">上传作品后可查看单作品数据。</p>}
  </section>
}

function AnalyticsOverview({ data }) {
  const [selected, setMetric] = useState('plays')
  const photo = data.work?.mediaKind === 'PHOTO'
  const visibleMetrics = photo ? metrics.slice(3) : metrics
  const [metric, label] = visibleMetrics.find(([key]) => key === selected) || visibleMetrics[0]
  const { totals } = data
  const points = data.points.map(point => ({ day: point.day, value: point.stats[metric] }))
  return <>
    <section className={panel}>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {visibleMetrics.map(([key, name]) => (
          <button type="button" key={key} aria-pressed={metric === key} onClick={() => setMetric(key)}
            className={'rounded-lg border p-3 text-left ' + (metric === key ? 'border-[#fe2c55] bg-rose-500/10' : 'border-zinc-800')}>
            <span className="block text-xs text-zinc-400">{name}</span>
            <strong className="mt-1 block text-lg tabular-nums" data-metric={key}>{formatMetric(key, totals[key])}</strong>
          </button>
        ))}
      </div>
      {!photo && <dl className="mt-4 grid grid-cols-2 gap-3 text-sm">
        <div><dt className="text-zinc-400">平均观看</dt><dd className="font-semibold">{totals.plays ? duration(totals.watchedMs / totals.plays) : '—'}</dd></div>
        <div><dt className="text-zinc-400">完播率</dt><dd className="font-semibold">
          {totals.plays ? (100 * totals.completed / totals.plays).toFixed(1) + '%' : '—'}
        </dd></div>
      </dl>}
    </section>
    <section className={panel}>
      <h2 className="mb-4 text-base font-bold">{label}趋势</h2>
      <StudioTrendChart points={points} formatValue={value => formatMetric(metric, value)} emptyHint="本期没有对应记录" />
    </section>
  </>
}

export function StudioAnalyticsPage() {
  return <StudioAnalyticsWorkspace />
}

export function StudioAnalyticsWorkspace({ videoId }) {
  const { token } = useAuth()
  const [params, setParams] = useSearchParams()
  const selected = Number(params.get('days'))
  const days = periods.includes(selected) ? selected : 7
  const tab = !videoId && tabs.some(([key]) => key === params.get('tab')) ? params.get('tab') : 'overview'
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [refresh, setRefresh] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    const options = { days, signal: controller.signal }
    setLoading(true)
    setError('')
    setData(null)
    const request = videoId ? apiClient.getStudioVideoAnalytics(token, videoId, options)
      : apiClient.getStudioChannelAnalytics(token, options)
    request.then(report => {
      if (!controller.signal.aborted) setData(report)
    }).catch(failure => {
      if (controller.signal.aborted) return
      setError(failure.status === 404 ? '找不到这条作品。' : '暂时无法读取分析数据，请重试。')
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false)
    })
    return () => controller.abort()
  }, [days, token, videoId, refresh])

  const updateParam = (key, value) => {
    const next = new URLSearchParams(params)
    next.set(key, value)
    setParams(next, { replace: true })
  }

  return <StudioLayout active="analytics" hidePageHeader>
    <div className="mx-auto max-w-5xl space-y-4 pb-8">
      {videoId && <div className="flex flex-wrap items-center gap-4 text-sm font-semibold">
        <Link className="inline-flex items-center gap-1 hover:underline" to={'/vibelystudio/analytics?tab=content&days=' + days}>
          <IoChevronBack aria-hidden />全部作品分析
        </Link>
        {data?.work && <Link className="hover:underline" to={'/vibelystudio/upload/post/' + videoId}>编辑作品</Link>}
        {data?.work?.published && <Link className="hover:underline" to={'/watch/' + videoId}>在 Feed 中查看</Link>}
      </div>}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold sm:text-2xl">{videoId ? '作品分析' : '创作者分析'}</h1>
          {data?.work && <p className="mt-1 break-words text-sm text-zinc-400">{data.work.title}</p>}
        </div>
        <div className="flex items-center gap-2">
          <select aria-label="统计周期" value={days} onChange={event => updateParam('days', event.target.value)}
            className="rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-sm text-zinc-300">
            {periods.map(period => <option key={period} value={period}>近 {period} 天</option>)}
          </select>
          <button type="button" disabled={loading} onClick={() => setRefresh(value => value + 1)}
            className="rounded-md border border-zinc-700 px-3 py-1.5 text-sm disabled:opacity-50">刷新</button>
        </div>
      </div>
      {!videoId && <div aria-label="分析分类" className="flex gap-4 border-b border-zinc-800 text-sm">
        {tabs.map(([key, label]) => <button type="button" aria-pressed={tab === key} key={key} onClick={() => updateParam('tab', key)}
          className={'border-b-2 px-1.5 pb-2 font-semibold ' + (tab === key ? 'border-[#fe2c55]' : 'border-transparent text-zinc-400')}>
          {label}
        </button>)}
      </div>}
      {loading && <p role="status" className="text-sm text-zinc-400">正在读取分析数据…</p>}
      {error && <p role="alert" className="text-sm text-rose-500">{error}</p>}
      {data && <>
        <p className="text-xs text-zinc-500">{data.from} 至 {data.to}（UTC）</p>
        {tab === 'overview' && <AnalyticsOverview data={data} />}
        {tab === 'content' && <TopWorks works={data.topWorks} days={days} />}
        {(tab === 'audience' || videoId && data.work?.mediaKind !== 'PHOTO') && <div className="grid gap-4 sm:grid-cols-2">
          <Distribution labels={sources} data={data.sources} title="播放来源" empty="本期没有来源记录" />
          <Distribution labels={audience} data={data.audiences} title="播放按观众类型划分" empty="本期没有观众记录" />
        </div>}
        {tab === 'followers' && <section className={panel}>
          <h2 className="text-base font-bold">粉丝变化</h2>
          <dl className="my-4 grid grid-cols-2 gap-3 text-sm">
            <div><dt className="text-zinc-400">当前粉丝</dt><dd className="font-semibold" data-metric="followers">{counts.format(data.followers)}</dd></div>
            <div><dt className="text-zinc-400">本期新增且仍关注</dt><dd className="font-semibold" data-metric="follows">{counts.format(data.totals.follows)}</dd></div>
          </dl>
          <StudioTrendChart points={data.points.map(point => ({ day: point.day, value: point.stats.follows }))} emptyHint="本期没有新增关注记录" />
        </section>}
      </>}
    </div>
  </StudioLayout>
}
