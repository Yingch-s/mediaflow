import React, { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { AdminLayout } from '@/features/admin/components/AdminLayout.jsx'
import { AdminResult, ModerationDialog, adminDate, useAdminStyles, workStatus } from '@/features/admin/components/ModerationControls.jsx'
import { adminAction, useAdminRecord } from '@/features/admin/api/moderationApi.js'
import { useAuth } from '@/features/auth/hooks/useAuth.js'
import { FeedPhotoCarousel } from '@/features/feed/components/FeedPhotoCarousel.jsx'

export function AdminPostDetailPage() {
  const { publicId } = useParams()
  const { token } = useAuth()
  const styles = useAdminStyles()
  const path = '/admin/posts/' + encodeURIComponent(publicId)
  const result = useAdminRecord(path)
  const work = result.value
  const preview = useAdminRecord(work?.status === 'UPLOADED' ? path + '/preview' : null)
  const [operation, setOperation] = useState(null)
  const restore = Boolean(operation?.removedAt)
  const images = preview.value?.gallery?.images ?? []

  return <AdminLayout active="posts" title="作品详情">
    <Link className="mb-4 inline-block text-sm text-rose-500 hover:underline" to="/admin/posts">返回作品管理</Link>
    <section className={styles.panel}>
      <AdminResult result={result}>{work && <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="space-y-3">
          <div className="min-w-0">
            <h2 className="break-words text-lg font-semibold">{work.title}</h2>
            <p className={styles.muted}>@{work.authorUsername} · {work.mediaKind === 'PHOTO' ? '图文' : '视频'}</p>
          </div>
          {work.description && <p className="whitespace-pre-wrap break-words text-sm">{work.description}</p>}
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-2 text-sm">
            <dt>状态</dt><dd>{workStatus(work)}</dd><dt>创建于</dt><dd>{adminDate(work.createdAt)}</dd>
            {work.publishedAt && <><dt>发布于</dt><dd>{adminDate(work.publishedAt)}</dd></>}
            {work.removedAt && <><dt>下架于</dt><dd>{adminDate(work.removedAt)}</dd></>}
          </dl>
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" className={styles.button} onClick={() => setOperation(work)}>
              {work.removedAt ? '恢复作品' : '下架作品'}
            </button>
            <Link className="text-rose-500 hover:underline" to={'/admin/moderation?targetType=WORK&targetId=' + work.id}>操作记录</Link>
          </div>
        </div>
        {work.status === 'UPLOADED' && <div className="min-w-0 space-y-2">
          <div className="flex flex-wrap items-center gap-3">
            <h3 className="font-semibold">作品预览</h3>
            <button type="button" className={styles.button} onClick={preview.reload} disabled={preview.busy}>刷新预览</button>
          </div>
          <AdminResult result={preview}>
            {preview.value?.video && <video controls preload="metadata" aria-label="视频预览"
              className="max-h-[28rem] w-full rounded-xl bg-black" src={preview.value.video.playbackUrl} />}
            {images.length > 0 && <div className="relative aspect-4/5 max-h-[30rem] overflow-hidden rounded-xl bg-black">
              <FeedPhotoCarousel urls={images.map(image => image.url)} resetKey={work.id} title={work.title} active={false} />
            </div>}
          </AdminResult>
        </div>}
      </div>}</AdminResult>
    </section>
    {operation && <ModerationDialog title={restore ? '恢复作品' : '下架作品'} onClose={() => setOperation(null)}
      onConfirm={async note => {
        await adminAction(token, path + '/moderation', { action: restore ? 'RESTORE' : 'TAKE_DOWN', revision: operation.revision, note })
        result.reload()
      }}>
      <p>{operation.title}。{restore ? '恢复后，作者可以重新发布。' : '公开链接立即停止签发，作者暂时无法重新发布。'}</p>
    </ModerationDialog>}
  </AdminLayout>
}
