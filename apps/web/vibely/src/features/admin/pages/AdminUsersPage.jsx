import React, { useState } from 'react'
import { Link } from 'react-router-dom'
import { AdminLayout } from '@/features/admin/components/AdminLayout.jsx'
import { AdminPagination } from '@/features/admin/components/AdminPagination.jsx'
import { AdminUsersPageSkeleton } from '@/features/admin/components/AdminListSkeletons.jsx'
import { AdminResult, ModerationDialog, adminDate, useAdminStyles } from '@/features/admin/components/ModerationControls.jsx'
import { adminAction, adminListPath, pageSize, useAdminRecord } from '@/features/admin/api/moderationApi.js'
import { useAuth } from '@/features/auth/hooks/useAuth.js'

export function AdminUsersPage({ suspendedOnly = false }) {
  const { token } = useAuth()
  const styles = useAdminStyles()
  const [filters, setFilters] = useState({ status: suspendedOnly ? 'SUSPENDED' : 'ALL', query: '', page: 0 })
  const [query, setQuery] = useState('')
  const [target, setTarget] = useState(null)
  const result = useAdminRecord(adminListPath('/admin/users', filters))
  const users = result.value?.items ?? []
  const restore = Boolean(target?.suspendedAt)

  function setStatus(status) {
    setFilters(current => ({ ...current, status, page: 0 }))
  }

  return <AdminLayout active={suspendedOnly ? 'banned' : 'users'} title={suspendedOnly ? '已停用账号' : '用户管理'}>
    <section className={styles.panel}>
      <form className="mb-4 flex flex-wrap items-end gap-3" onSubmit={event => {
        event.preventDefault()
        setFilters(current => ({ ...current, query: query.trim(), page: 0 }))
      }}>
        <label className="grid flex-1 gap-1 text-sm">搜索账号
          <input className={styles.field} value={query} maxLength={140} onChange={event => setQuery(event.target.value)}
            placeholder="账号名、显示名称或 ID" />
        </label>
        {!suspendedOnly && <label className="grid gap-1 text-sm">账号状态
          <select className={styles.field} value={filters.status} onChange={event => setStatus(event.target.value)}>
            <option value="ALL">全部</option><option value="ACTIVE">可用</option><option value="SUSPENDED">管理员停用</option>
            <option value="DEACTIVATED">自助停用</option>
          </select>
        </label>}
        <button type="submit" className={styles.button}>搜索</button>
      </form>
      {result.busy ? <AdminUsersPageSkeleton /> : <AdminResult result={result} empty={users.length ? null : '没有符合条件的账号。'}>
        <p className={'mb-3 text-sm ' + styles.muted}>共 {result.value?.total ?? 0} 个账号</p>
        <div className="overflow-x-auto"><table className="w-full min-w-[34rem] table-auto text-left text-sm">
          <thead><tr className={'border-b ' + styles.line}>
            <th className="p-2">账号</th><th className="p-2">角色</th><th className="p-2">状态</th><th className="p-2">操作</th>
          </tr></thead>
          <tbody>{users.map(user => <tr key={user.id} className={'border-b ' + styles.line}>
            <td className="p-2"><strong>{user.displayName}</strong><p className={styles.muted}>@{user.username}</p></td>
            <td className="p-2">{user.role === 'ADMIN' ? '管理员' : '普通用户'}</td>
            <td className="p-2">{user.suspendedAt ? <><strong>已停用</strong><p className={styles.muted}>{adminDate(user.suspendedAt)}</p></>
              : user.deactivatedAt ? <><strong>自助停用</strong><p className={styles.muted}>{adminDate(user.deactivatedAt)}</p></>
              : user.privateAccount ? '可用 · 私密' : '可用'}</td>
            <td className="p-2"><div className="flex flex-wrap items-center gap-2">
              {user.role === 'USER' && (!user.deactivatedAt || user.suspendedAt) && <button type="button" className={styles.button} onClick={() => setTarget(user)}>
                {user.suspendedAt ? '恢复账号' : '停用账号'}
              </button>}
              <Link className="text-rose-500 hover:underline" to={'/admin/moderation?targetType=ACCOUNT&targetId=' + user.id}>操作记录</Link>
            </div></td>
          </tr>)}</tbody>
        </table></div>
        <AdminPagination className="mt-4" page={filters.page} total={result.value?.total ?? 0} pageSize={pageSize}
          hasNext={result.value?.hasNext} onPageChange={page => setFilters(current => ({ ...current, page }))} />
      </AdminResult>}
    </section>
    {target && <ModerationDialog title={restore ? '恢复账号' : '停用账号'} onClose={() => setTarget(null)}
      onConfirm={async note => {
        await adminAction(token, '/admin/users/' + target.id + '/moderation', {
          action: restore ? 'RESTORE' : 'SUSPEND', note, revision: target.revision,
        })
        if (users.length === 1 && filters.page > 0 && filters.status !== 'ALL') {
          setFilters(current => ({ ...current, page: current.page - 1 }))
        }
        result.reload()
      }}>
      <p>@{target.username}。{restore ? '账号可以重新登录，原先的公开作品可再次访问。' : '结束现有登录会话，并从公开页面隐藏其作品。'}</p>
    </ModerationDialog>}
  </AdminLayout>
}
