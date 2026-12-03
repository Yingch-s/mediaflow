import React, { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { AdminLayout } from '@/features/admin/components/AdminLayout.jsx'
import { AdminPagination } from '@/features/admin/components/AdminPagination.jsx'
import { AdminResult, ModerationDialog, actionLabels, adminDate, useAdminStyles } from '@/features/admin/components/ModerationControls.jsx'
import { adminAction, adminListPath, pageSize, useAdminRecord } from '@/features/admin/api/moderationApi.js'
import { useAuth } from '@/features/auth/hooks/useAuth.js'

const reportState = { OPEN: '待审核', DISMISSED: '已驳回', TAKEN_DOWN: '已下架' }

export function AdminModerationPage() {
  const [params, setParams] = useSearchParams()
  const type = params.get('targetType')
  const id = params.get('targetId')
  const audit = params.get('tab') === 'actions' || Boolean(type && id)
  const styles = useAdminStyles()

  return <AdminLayout active="moderation" title="内容审核">
    <nav aria-label="审核后台" className="mb-4 flex flex-wrap gap-2">
      <button type="button" className={styles.button} aria-pressed={!audit} onClick={() => setParams({})}>举报队列</button>
      <button type="button" className={styles.button} aria-pressed={audit} onClick={() => setParams({ tab: 'actions' })}>操作记录</button>
    </nav>
    {audit ? <ActionHistory key={id ?? 'all'} type={type} id={id}
      onClear={() => setParams({ tab: 'actions' })} /> : <ReportQueue />}
  </AdminLayout>
}

function ReportQueue() {
  const { token } = useAuth()
  const styles = useAdminStyles()
  const [state, setState] = useState('OPEN')
  const [page, setPage] = useState(0)
  const [target, setTarget] = useState(null)
  const result = useAdminRecord(adminListPath('/admin/moderation/reports', { state, page }))
  const reports = result.value?.items ?? []
  const removing = target?.action === 'TAKE_DOWN'

  return <section className={styles.panel}>
    <label className="mb-4 flex w-fit flex-wrap items-center gap-2 text-sm">举报状态
      <select className={styles.field} value={state} onChange={event => {
        setState(event.target.value)
        setPage(0)
      }}>
        <option value="ALL">全部</option><option value="OPEN">待审核</option>
        <option value="DISMISSED">已驳回</option><option value="TAKEN_DOWN">已下架</option>
      </select>
    </label>
    <AdminResult result={result} empty={reports.length ? null : '没有符合条件的举报。'}>
      <ul className="space-y-3" aria-label="举报列表">{reports.map(report => <li key={report.id}
        className={'rounded-lg border p-3 text-sm ' + styles.line}>
        <div className="flex flex-wrap justify-between gap-2">
          <div><Link to={'/admin/posts/' + report.workId} className="font-semibold text-rose-500 hover:underline">
            {report.title}</Link> <span className={styles.muted}>{report.mediaKind === 'PHOTO' ? '图文' : '视频'}</span></div>
          <span>{reportState[report.state]}</span>
        </div>
        <p className={'mt-1 ' + styles.muted}>举报人 @{report.reporter} · {adminDate(report.createdAt)}</p>
        <p className="mt-2 whitespace-pre-wrap break-words">{report.reason}</p>
        {report.state === 'OPEN' ? <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" className={styles.button} onClick={() => setTarget({ report, action: 'DISMISS' })}>驳回举报</button>
          <button type="button" className={styles.button} onClick={() => setTarget({ report, action: 'TAKE_DOWN' })}>下架作品</button>
        </div> : <p className={'mt-2 whitespace-pre-wrap break-words ' + styles.muted}>
          @{report.reviewer} · {adminDate(report.resolvedAt)} · {report.resolutionNote}</p>}
      </li>)}</ul>
      <AdminPagination className="mt-4" page={page} total={result.value?.total ?? 0} pageSize={pageSize}
        hasNext={result.value?.hasNext} onPageChange={setPage} />
    </AdminResult>
    {target && <ModerationDialog title={removing ? '下架作品' : '驳回举报'} onClose={() => setTarget(null)}
      onConfirm={async note => {
        await adminAction(token, '/admin/moderation/reports/' + target.report.id + '/resolution', { action: target.action, note })
        if (reports.length === 1 && state === 'OPEN' && page > 0) setPage(page - 1)
        result.reload()
      }}>
      <p>{target.report.title}。{removing ? '下架这次发布的作品并完成该举报。' : '确认记录这条举报的驳回结果。'}</p>
    </ModerationDialog>}
  </section>
}

function ActionHistory({ type, id, onClear }) {
  const [page, setPage] = useState(0)
  const styles = useAdminStyles()
  const result = useAdminRecord(adminListPath('/admin/moderation/actions', {
    page, ...(type && id ? { targetType: type, targetId: id } : {}),
  }))
  const items = result.value?.items ?? []
  return <section className={styles.panel}>
    {id && <button type="button" className={styles.button + ' mb-4'} onClick={onClear}>查看所有操作</button>}
    <AdminResult result={result} empty={items.length ? null : '暂无操作记录。'}>
      <ul className="space-y-3" aria-label="操作记录">{items.map(item => <li key={item.id}
        className={'rounded-lg border p-3 text-sm ' + styles.line}>
        <div className="flex flex-wrap justify-between gap-2">
          <strong>{actionLabels[item.action] ?? item.action}</strong>
          <time dateTime={item.createdAt} className={styles.muted}>{adminDate(item.createdAt)}</time>
        </div>
        <p className="mt-1 whitespace-pre-wrap break-words">{item.note}</p>
        <p className={'mt-1 flex flex-wrap gap-2 ' + styles.muted}>
          <span>操作人 @{item.actor}</span>
          {item.targetType === 'WORK'
            ? <Link className="text-rose-500 hover:underline" to={'/admin/posts/' + item.targetId}>查看作品</Link>
            : <span>账号 ID {item.targetId}</span>}
        </p>
      </li>)}</ul>
      <AdminPagination className="mt-4" page={page} total={result.value?.total ?? 0} pageSize={pageSize}
        hasNext={result.value?.hasNext} onPageChange={setPage} />
    </AdminResult>
  </section>
}
