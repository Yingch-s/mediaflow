import React, { useEffect, useMemo, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { IoChatbubbleEllipsesOutline, IoSearchOutline, IoShieldOutline, IoVideocamOutline } from 'react-icons/io5'
import { VibelyWordmark } from '@/shared/components/VibelyWordmark.jsx'
import { privacyPath, termsPath } from '@/features/legal/components/PolicyPage.jsx'

const guides = [
  {
    id: 'publishing', title: '上传与发布', Icon: IoVideocamOutline,
    entries: [
      { id: 'upload', title: '支持哪些视频和图文格式？', answer: '在 Studio 上传最高 512 MiB 的 MP4，超过 32 MiB 会自动分片。图文支持 JPG 和 PNG，最多 9 张，每张最大 5 MiB。上传后在「我的作品」查看处理状态。', action: ['打开上传页', '/vibelystudio/upload'] },
      { id: 'publish', title: '怎么发布、撤回或重试处理？', answer: '打开「我的作品」，在处理完成的作品上点击发布。撤回会从公开 Feed 中移除作品。上传中断可重新选择原文件续传，转码失败时可从作品列表重试。', action: ['打开我的作品', '/vibelystudio/posts'] },
      { id: 'live', title: '直播回放在哪里？', answer: '开播前选择录制。结束后，回放会在 Studio 生成视频草稿。预览并发布后，观众可从直播间打开回放。', action: ['打开直播', '/live'] },
    ],
  },
  {
    id: 'safety', title: '账号与隐私', Icon: IoShieldOutline,
    entries: [
      { id: 'private', title: '谁能看到私密账号的作品？', answer: '开启私密账号后，已批准的关注者仍可查看发布的作品。你可以在设置中处理待批准的关注申请。', action: ['管理隐私设置', '/login?redirect_url=%2Fsettings'] },
      { id: 'account', title: '怎么导出数据、停用或删除账号？', answer: '在设置的「账号数据」下载 JSON。暂时停用会退出登录并隐藏作品，原密码可以恢复账号。永久删除需要密码和确认文字，完成后无法恢复。', action: ['查看账号数据处理说明', privacyPath + '#account-controls'] },
      { id: 'appeal', title: '被管理员停用后如何申诉？', answer: '打开账号申诉页，用原账号和密码提交说明。审核结果可在同一页查询。管理员批准后，可重新登录。', action: ['提交或查询申诉', '/account/appeal'] },
    ],
  },
  {
    id: 'community', title: '互动与私信', Icon: IoChatbubbleEllipsesOutline,
    entries: [
      { id: 'report', title: '怎么举报视频或图文？', answer: '登录后，在 Feed 找到对应作品，选择「举报作品」并填写原因。此记录会进入管理员审核队列。', action: ['返回 Feed', '/'] },
      { id: 'attachments', title: '私信可以发送哪些附件？', answer: '会话接受后，可发送 JPG、PNG、MP4 或 PDF，单文件最多 32 MiB。图片和兼容的 MP4 可以预览，PDF 可以下载。发送失败时可以重试未完成的附件。', action: ['打开私信', '/messages'] },
    ],
  },
]

export function SupportPage() {
  const [query, setQuery] = useState('')
  const { hash } = useLocation()
  const match = query.trim().toLocaleLowerCase('zh-CN')
  const visible = useMemo(() => guides.map(group => ({
    ...group, entries: group.entries.filter(entry =>
      [group.title, entry.title, entry.answer].some(value => value.toLocaleLowerCase('zh-CN').includes(match))),
  })).filter(group => group.entries.length), [match])
  useEffect(() => { document.title = '帮助中心 · MediaFlow' }, [])
  useEffect(() => {
    if (!hash) return
    const target = document.getElementById(hash.slice(1))
    if (target instanceof HTMLDetailsElement) target.open = true
    target?.scrollIntoView({ block: 'start' })
  }, [hash])

  return <div className="vibely-chrome vibely-support-page min-h-dvh bg-black text-zinc-100">
    <header className="support-header sticky top-0 z-40 border-b backdrop-blur-sm">
      <div className="mx-auto flex max-w-[1120px] items-center justify-between gap-3 px-4 py-3 sm:px-6">
        <Link to="/" aria-label="MediaFlow 首页" className="support-brand"><VibelyWordmark className="h-7 w-auto" /></Link>
        <Link to="/" className="support-footer-link text-sm hover:underline">返回观看</Link>
      </div>
    </header>
    <main className="mx-auto max-w-[1120px] px-4 py-8 sm:px-6 sm:py-12">
      <div className="mx-auto max-w-2xl text-center">
        <h1 className="support-hero-title text-3xl font-bold">帮助中心</h1>
        <label className="support-search-field mt-5 flex min-w-0 items-center rounded-full px-4 py-3">
          <IoSearchOutline className="support-search-icon shrink-0 text-xl" aria-hidden />
          <span className="sr-only">搜索帮助</span>
          <input type="search" maxLength={120} value={query} onChange={event => setQuery(event.target.value)}
            placeholder="搜索上传、举报或账号问题" className="support-search-input min-w-0 flex-1 bg-transparent pl-3 outline-none" />
        </label>
      </div>
      {!match && <nav aria-label="帮助分类" className="mt-8 grid gap-3 sm:grid-cols-3">
        {guides.map(({ id, title, Icon }) => <a key={id} href={'#' + id}
          className="support-category-card flex items-center gap-3 rounded-xl border p-4 font-semibold">
          <Icon className="shrink-0 text-xl text-rose-500" aria-hidden />{title}
        </a>)}
      </nav>}
      <div className="mt-8 space-y-6">
        {!visible.length && <p role="status" className="support-muted text-center">没有匹配的问题。</p>}
        {visible.map(group => <section key={group.id} id={group.id} className="scroll-mt-20">
          <h2 className="support-section-title mb-2 text-xl font-bold">{group.title}</h2>
          <div className="space-y-2">
            {group.entries.map(({ id, title, answer, action }) => <details key={id} id={id} open={Boolean(match) || hash === '#' + id}
              className="support-category-card scroll-mt-20 rounded-lg border p-3 sm:px-4">
              <summary className="support-category-title cursor-pointer font-medium">{title}</summary>
              <p className="support-category-desc mt-2 text-sm leading-relaxed">{answer}</p>
              <Link to={action[1]} className="mt-2 inline-block text-sm font-semibold text-rose-500 hover:underline">{action[0]}</Link>
            </details>)}
          </div>
        </section>)}
      </div>
      <footer className="support-footer mt-10 flex flex-wrap items-center justify-center gap-4 border-t pt-5 text-sm">
        <Link to={termsPath} className="support-footer-link hover:underline">使用规则</Link>
        <Link to={privacyPath} className="support-footer-link hover:underline">隐私与数据</Link>
      </footer>
    </main>
  </div>
}
