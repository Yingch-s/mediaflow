import React, { useState } from 'react'
import { Link } from 'react-router-dom'
import { AdminLayout } from '@/features/admin/components/AdminLayout.jsx'
import { AdminPagination } from '@/features/admin/components/AdminPagination.jsx'
import { AdminPostsPageSkeleton } from '@/features/admin/components/AdminListSkeletons.jsx'
import { AdminResult, adminDate, useAdminStyles, workStatus } from '@/features/admin/components/ModerationControls.jsx'
import { adminListPath, pageSize, useAdminRecord } from '@/features/admin/api/moderationApi.js'

export function AdminPostsPage() {
  const styles = useAdminStyles()
  const [filters, setFilters] = useState({ query: '', status: 'ALL', page: 0 })
  const [query, setQuery] = useState('')
  const result = useAdminRecord(adminListPath('/admin/posts', filters))
  const works = result.value?.items ?? []

  return <AdminLayout active="posts" title="作品管理">
    <section className={styles.panel}>
      <form className="mb-4 flex flex-wrap items-end gap-3" onSubmit={event => {
        event.preventDefault()
        setFilters(current => ({ ...current, page: 0, query: query.trim() }))
      }}>
        <label className="grid flex-1 gap-1 text-sm">搜索作品
          <input className={styles.field} value={query} maxLength={140} onChange={event => setQuery(event.target.value)}
            placeholder="标题、作者或作品 ID" />
        </label>
        <label className="grid gap-1 text-sm">作品状态
          <select className={styles.field} value={filters.status}
            onChange={event => setFilters(current => ({ ...current, status: event.target.value, page: 0 }))}>
            <option value="ALL">全部</option><option value="PUBLISHED">已发布</option><option value="DRAFT">草稿</option>
            <option value="PENDING_UPLOAD">待上传</option><option value="REMOVED">已下架</option>
          </select>
        </label>
        <button type="submit" className={styles.button}>搜索</button>
      </form>
      {result.busy ? <AdminPostsPageSkeleton /> : <AdminResult result={result} empty={works.length ? null : '没有符合条件的作品。'}>
        <p className={'mb-3 text-sm ' + styles.muted}>共 {result.value?.total ?? 0} 条作品</p>
        <div className="overflow-x-auto"><table className="w-full min-w-[32rem] text-left text-sm">
          <thead><tr className={'border-b ' + styles.line}>
            <th className="p-2">作品</th><th className="p-2">作者</th><th className="p-2">状态</th><th className="p-2">创建于</th>
          </tr></thead>
          <tbody>{works.map(work => <tr key={work.id} className={'border-b ' + styles.line}>
            <td className="p-2"><Link to={'/admin/posts/' + work.id} className="font-semibold text-rose-500 hover:underline">
              {work.title}</Link><p className={styles.muted}>{work.mediaKind === 'PHOTO' ? '图文' : '视频'}</p></td>
            <td className="p-2">@{work.authorUsername}</td><td className="p-2">{workStatus(work)}</td>
            <td className="p-2">{adminDate(work.createdAt)}</td>
          </tr>)}</tbody>
        </table></div>
        <AdminPagination className="mt-4" page={filters.page} total={result.value?.total ?? 0} pageSize={pageSize}
          hasNext={result.value?.hasNext} onPageChange={page => setFilters(current => ({ ...current, page }))} />
      </AdminResult>}
    </section>
  </AdminLayout>
}
