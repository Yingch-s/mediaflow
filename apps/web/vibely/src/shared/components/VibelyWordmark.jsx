import React from 'react'
import { IoPlay } from 'react-icons/io5'

export function VibelyMarkIcon({ className = 'h-7 w-7' }) {
  return <span aria-hidden className={`${className} inline-grid shrink-0 place-items-center rounded-lg bg-violet-400 text-zinc-950`}>
    <IoPlay />
  </span>
}

export function VibelyWordmark({ className = 'h-9 w-auto' }) {
  return <span className={`${className} inline-flex items-center gap-2 text-xl font-bold tracking-tight`}>
    <VibelyMarkIcon />MediaFlow
  </span>
}
