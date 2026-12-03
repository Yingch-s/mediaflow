import React, { useEffect, useState } from 'react'
import { request } from '@mediaflow/api'
import { AdminLayout } from '@/features/admin/components/AdminLayout.jsx'
import { useAuth } from '@/features/auth/hooks/useAuth.js'
import { useTheme } from '@/shared/theme/ThemeContext.jsx'

const integer = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 0 })
const decimal = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 })
const percent = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 2 })
const number = (value, display = decimal) => Number.isFinite(value) ? display.format(value) : '—'
const millis = (value) => Number.isFinite(value) ? `${number(value * 1000)} ms` : '—'

export function AdminMonitorPage() {
  const { token } = useAuth()
  const { resolved } = useTheme()
  const light = resolved === 'light'
  const [minutes, setMinutes] = useState(15)
  const [revision, setRevision] = useState(0)
  const [sample, setSample] = useState(null)
  const [search, setSearch] = useState('')
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    setBusy(true)
    setError('')
    request(`/admin/monitor?minutes=${minutes}`, { signal: controller.signal }, token).then(snapshot => {
      if (!controller.signal.aborted) setSample(snapshot)
    }).catch(failure => {
      if (!controller.signal.aborted) setError(failure.status === 403 ? '当前账号没有监控权限。' : '暂时无法读取运行指标。')
    }).finally(() => { if (!controller.signal.aborted) setBusy(false) })
    return () => controller.abort()
  }, [minutes, revision, token])

  const values = sample?.minutes === minutes ? sample : null
  const summary = values?.summary ?? {}
  const health = summary.apiUp === undefined ? '未采集' : summary.apiUp > 0 ? '采集中' : '不可用'
  const cards = [
    ['API 采集', health],
    ['互动待处理', number(summary.interactionPending, integer)],
    ['媒体待投递', number(summary.mediaPending, integer)],
    ['转码排队', number(summary.queuedVideos, integer)],
    ['热榜缓存命中', number(summary.rankingHitRatio, percent)],
    ['限流拒绝（估算）', number(summary.rateRejected, integer)],
    ['转码处理 P95', millis(summary.transcodeP95Seconds)],
  ]
  const routes = (values?.routes ?? []).filter(route => `${route.method} ${route.path}`.toLowerCase().includes(search.trim().toLowerCase()))
  const panel = light ? 'border-zinc-200 bg-white' : 'border-zinc-800 bg-zinc-950'
  const input = light ? 'border-zinc-300 bg-white' : 'border-zinc-700 bg-zinc-900'
  const muted = light ? 'text-zinc-600' : 'text-zinc-400'
  const btn = `rounded-lg border px-3 py-2 text-sm disabled:opacity-50 ${input}`

  return (
    <AdminLayout active="monitor" title="运行监控">
      <div className="space-y-5 pb-5" aria-busy={busy}>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex items-end gap-2">
            <label className="flex flex-col gap-1 text-xs">统计区间
              <select className={btn} value={minutes} onChange={event => setMinutes(Number(event.target.value))}>
                <option value={5}>最近 5 分钟</option><option value={15}>最近 15 分钟</option><option value={60}>最近 1 小时</option>
              </select>
            </label>
            <button className={btn} type="button" disabled={busy} onClick={() => setRevision(value => value + 1)}>刷新</button>
          </div>
          {values && <time dateTime={values.sampledAt} className={`text-xs ${muted}`}>更新于 {new Date(values.sampledAt).toLocaleString('zh-CN')}</time>}
        </div>
        {error && <p role="alert" className="rounded-xl border border-rose-500/40 px-4 py-3 text-sm text-rose-500">{error}</p>}
        {!values && busy && <p role="status" className={`text-sm ${muted}`}>正在读取指标…</p>}
        {values && <>
          <dl className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-7">
            {cards.map(([label, value]) => <div key={label} className={`rounded-xl border p-3 ${panel}`}>
              <dt className={`text-xs ${muted}`}>{label}</dt>
              <dd className="mt-2 text-lg font-bold tabular-nums sm:text-xl">{value}</dd>
            </div>)}
          </dl>
          <section className={`rounded-xl border ${panel}`} aria-labelledby="route-metrics-title">
            <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
              <h2 id="route-metrics-title" className="text-base font-semibold">接口指标</h2>
              <input className={`max-w-full rounded-lg border px-3 py-2 text-sm ${input}`} aria-label="筛选接口"
                placeholder="筛选方法或路径" value={search} onChange={event => setSearch(event.target.value)} />
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] text-left text-sm tabular-nums">
                <thead className={muted}><tr>
                  {['方法', '路径', '请求/秒', 'P95', 'P99', '5xx 比例'].map(label => <th key={label} scope="col" className="px-4 py-2 font-medium">{label}</th>)}
                </tr></thead>
                <tbody>
                  {routes.map(route => <tr key={`${route.method} ${route.path}`} className={light ? 'border-t border-zinc-100' : 'border-t border-zinc-800'}>
                    <td className="px-4 py-2">{route.method}</td><td className="px-4 py-2 font-mono text-xs">{route.path}</td>
                    <td className="px-4 py-2">{number(route.qps)}</td><td className="px-4 py-2">{millis(route.p95Seconds)}</td>
                    <td className="px-4 py-2">{millis(route.p99Seconds)}</td><td className="px-4 py-2">{number(route.errorRatio, percent)}</td>
                  </tr>)}
                  {!routes.length && <tr><td className={`px-4 py-6 ${muted}`} colSpan={6}>此区间暂无匹配的请求数据</td></tr>}
                </tbody>
              </table>
            </div>
          </section>
        </>}
      </div>
    </AdminLayout>
  )
}
