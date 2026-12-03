import React, { useState } from 'react'
import { Link } from 'react-router-dom'
import { AdminLayout } from '@/features/admin/components/AdminLayout.jsx'
import { AdminPagination } from '@/features/admin/components/AdminPagination.jsx'
import { AdminResult, ModerationDialog, adminDate, useAdminStyles } from '@/features/admin/components/ModerationControls.jsx'
import { adminAction, adminListPath, pageSize, useAdminRecord } from '@/features/admin/api/moderationApi.js'
import { useAuth } from '@/features/auth/hooks/useAuth.js'
import { appealStates } from '@/mediaflow/appealStates.js'

export function AdminBanAppealsPage() {
  const { token } = useAuth()
  const styles = useAdminStyles()
  const [filters, setFilters] = useState({ state: 'OPEN', page: 0 })
  const [target, setTarget] = useState(null)
  const result = useAdminRecord(adminListPath('/admin/ban-appeals', filters))
  const appeals = result.value?.items ?? []
  const approves = target?.state === 'APPROVED'

  return <AdminLayout active="appeals" title="账号申诉">
    <section className={styles.panel}>
      <label className="mb-4 grid w-fit gap-1 text-sm">审核状态
        <select className={styles.field} value={filters.state}
          onChange={event => setFilters({ state: event.target.value, page: 0 })}>
          <option value="ALL">全部</option>
          {Object.entries(appealStates).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      <AdminResult result={result} empty={appeals.length ? null : '没有符合条件的申诉。'}>
        <div className="space-y-3">
          {appeals.map(appeal => <article key={appeal.id} aria-label={'@' + appeal.username}
            className={'space-y-2 rounded-lg border p-3 ' + styles.line}>
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <h2 className="break-all font-semibold">@{appeal.username}</h2>
              <p className={'text-sm ' + styles.muted}>{appealStates[appeal.state]} · {adminDate(appeal.submittedAt)}</p>
            </div>
            <p className="whitespace-pre-wrap break-words text-sm">{appeal.explanation}</p>
            {appeal.decidedAt && <div className={'space-y-1 text-sm ' + styles.muted}>
              <p>处理时间 {adminDate(appeal.decidedAt)}</p>
              <p className="whitespace-pre-wrap break-words">{appeal.decisionNote}</p>
            </div>}
            <div className="flex flex-wrap items-center gap-2">
              {appeal.state === 'OPEN' && <>
                <button type="button" className={styles.button} onClick={() => setTarget({ appeal, state: 'APPROVED' })}>批准</button>
                <button type="button" className={styles.button} onClick={() => setTarget({ appeal, state: 'REJECTED' })}>驳回</button>
              </>}
              <Link className="text-sm text-rose-500 hover:underline"
                to={'/admin/moderation?targetType=ACCOUNT&targetId=' + appeal.accountId}>操作记录</Link>
            </div>
          </article>)}
        </div>
        <AdminPagination className="mt-4" page={filters.page} total={result.value?.total ?? 0}
          pageSize={pageSize} hasNext={result.value?.hasNext}
          onPageChange={page => setFilters(current => ({ ...current, page }))} />
      </AdminResult>
    </section>
    {target && <ModerationDialog title={approves ? '批准账号申诉' : '驳回账号申诉'} onClose={() => setTarget(null)}
      onConfirm={async note => {
        await adminAction(token, '/admin/ban-appeals/' + target.appeal.id + '/decision', { state: target.state, note })
        if (filters.state === 'OPEN' && appeals.length === 1 && filters.page > 0) {
          setFilters(current => ({ ...current, page: current.page - 1 }))
        }
        result.reload()
      }}>
      <p>@{target.appeal.username}。{approves ? '审核通过后会解除管理员停用。' : '审核驳回后会保留管理员停用。'}</p>
      <p>用户可以查看操作说明。</p>
    </ModerationDialog>}
  </AdminLayout>
}

export default AdminBanAppealsPage
