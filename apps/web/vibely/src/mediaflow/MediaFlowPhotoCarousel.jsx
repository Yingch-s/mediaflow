import React, { useState } from 'react'
import { FeedPhotoCarousel } from '@/features/feed/components/FeedPhotoCarousel.jsx'
import { usePhotoGallery } from './photos.js'

export function MediaFlowPhotoCarousel({ video, active, paused, token, onClick }) {
  const gallery = usePhotoGallery(active ? video.publicId : null, token)
  const [imageFailed, setImageFailed] = useState(false)
  if (!active) return video.thumbnailUrl
    ? <img src={video.thumbnailUrl} alt="" loading="lazy" className="h-full w-full object-contain" />
    : null
  if (imageFailed || gallery.error) return (
    <div role="alert" className="flex h-full flex-col items-center justify-center gap-3 bg-black px-4 text-sm text-white">
      <p>{gallery.error || '暂时无法显示图片。'}</p>
      <button type="button" onClick={() => { setImageFailed(false); gallery.retry() }}
        className="rounded-md bg-[#fe2c55] px-4 py-2 font-semibold text-white">重新加载</button>
    </div>
  )
  if (!gallery.images.length) return (
    <p role="status" className="grid h-full place-items-center bg-black text-sm text-white">正在加载图片…</p>
  )
  return <FeedPhotoCarousel urls={gallery.images} resetKey={video.publicId} title={video.title} controlsAtTop
    active={!paused} onClick={onClick} onImageError={() => setImageFailed(true)} />
}
