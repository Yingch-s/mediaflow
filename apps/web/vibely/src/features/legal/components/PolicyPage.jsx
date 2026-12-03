import React, { useEffect } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { VibelyWordmark } from '@/shared/components/VibelyWordmark.jsx'

export const termsPath = '/legal/page/row/terms-of-service'
export const privacyPath = '/legal/page/row/privacy-policy'

export function PolicyPage({ title, sections, related }) {
  const { hash } = useLocation()
  useEffect(() => { document.title = title + ' · MediaFlow' }, [title])
  useEffect(() => {
    if (hash) document.getElementById(hash.slice(1))?.scrollIntoView({ block: 'start' })
  }, [hash])

  return <div className="vibely-chrome vibely-support-page min-h-dvh bg-black text-zinc-100">
    <header className="support-header sticky top-0 z-40 border-b">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
        <Link to="/" aria-label="MediaFlow 首页" className="support-brand"><VibelyWordmark className="h-7 w-auto" /></Link>
        <nav aria-label="站点说明" className="flex flex-wrap gap-4 text-sm">
          <Link to="/support" className="support-footer-link hover:underline">帮助中心</Link>
          <Link to={related.path} className="support-footer-link hover:underline">{related.label}</Link>
        </nav>
      </div>
    </header>
    <main className="mx-auto grid max-w-6xl items-start gap-5 px-4 py-7 md:grid-cols-[220px_1fr] sm:px-6">
      <nav aria-label="目录" className="support-category-card rounded-xl border p-4 md:sticky md:top-20">
        <h2 className="text-sm font-semibold">目录</h2>
        <ul className="mt-2 space-y-2 text-sm">
          {sections.map(section => <li key={section.id}><a className="support-footer-link hover:underline"
            href={'#' + section.id}>{section.title}</a></li>)}
        </ul>
      </nav>
      <article className="support-category-card min-w-0 space-y-7 rounded-xl border p-5 sm:p-8">
        <h1 className="support-hero-title text-3xl font-bold">{title}</h1>
        {sections.map(({ id, title: heading, body }) => <section key={id} id={id} className="scroll-mt-20 space-y-2">
          <h2 className="support-section-title text-xl font-semibold">{heading}</h2>
          <div className="support-category-desc space-y-2 leading-relaxed">{body}</div>
        </section>)}
      </article>
    </main>
  </div>
}
