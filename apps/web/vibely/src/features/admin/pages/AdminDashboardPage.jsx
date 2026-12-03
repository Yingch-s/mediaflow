import React from 'react'
import { Link } from 'react-router-dom'
import { IoPeopleOutline, IoShieldCheckmarkOutline, IoVideocamOutline } from 'react-icons/io5'
import { AdminLayout } from '@/features/admin/components/AdminLayout.jsx'
import { AdminResult, useAdminStyles } from '@/features/admin/components/ModerationControls.jsx'
import { useAdminRecord } from '@/features/admin/api/moderationApi.js'

const cards = [
  { label: '账号', count: 'accounts', detail: 'suspendedAccounts', detailLabel: '已停用', to: '/admin/users', icon: IoPeopleOutline },
  { label: '作品', count: 'works', detail: 'removedWorks', detailLabel: '已下架', to: '/admin/posts', icon: IoVideocamOutline },
  { label: '待审核举报', count: 'openReports', detail: 'resolvedReports', detailLabel: '已处理', to: '/admin/moderation', icon: IoShieldCheckmarkOutline },
]

export function AdminDashboardPage() {
  const styles = useAdminStyles()
  const result = useAdminRecord('/admin/dashboard')
  return <AdminLayout active="dashboard" title="平台概览">
    <AdminResult result={result}>
      {result.value && <div className="grid gap-4 sm:grid-cols-3">{cards.map(card => {
        const Icon = card.icon
        return <Link key={card.count} to={card.to} className={styles.panel + ' focus-visible:outline-rose-500'}>
          <div className="flex items-center gap-2 text-sm"><Icon aria-hidden />{card.label}</div>
          <strong className="mt-2 block text-3xl">{result.value[card.count]}</strong>
          <p className={'mt-1 text-sm ' + styles.muted}>{card.detailLabel} {result.value[card.detail]}</p>
        </Link>
      })}</div>}
    </AdminResult>
  </AdminLayout>
}
