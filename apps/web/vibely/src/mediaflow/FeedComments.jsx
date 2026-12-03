import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { IoArrowUp, IoChevronDown } from 'react-icons/io5'
import { useAuth } from '@mediaflow/auth'
import { FeedCommentsFrame, FeedCommentRow } from '@/features/comment/components/FeedCommentsPanel.jsx'
import { FeedCommentsEmptyState } from '@/features/comment/components/FeedCommentsEmptyState.jsx'
import { formatRelativeTimeVi } from '@/shared/utils/relativeTimeVi.js'

const ROOT = 'roots'
const linkClass = 'text-sm font-semibold text-zinc-300 hover:text-white hover:underline'

function errorMessage(error) {
  if (error.status === 404) return '这条作品或评论已不可用。'
  if (error.status === 400) return '评论须包含 1 到 500 个字符。'
  if (error.status === 409) return '发送请求存在冲突，请修改内容后重试。'
  return '操作失败，请重试。'
}

function CommentComposer({ reply = false, disabled, onSubmit, onCancel }) {
  const [draft, setDraft] = useState('')
  const label = reply ? '回复内容' : '评论内容'
  return <form className="flex items-center gap-2" onSubmit={async event => {
    event.preventDefault()
    if (draft.trim() && await onSubmit(draft.trim())) setDraft('')
  }}>
    <input value={draft} onChange={event => setDraft(event.target.value)} aria-label={label}
      placeholder={reply ? '添加回复…' : '添加评论…'} maxLength={500} disabled={disabled}
      className="min-w-0 flex-1 rounded-lg bg-[#252525] px-3 py-2 text-base text-zinc-100 placeholder:text-zinc-400" />
    <button type="submit" aria-label={reply ? '发送回复' : '发送评论'}
      disabled={disabled || !draft.trim()} className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-[#fe2c55] text-white disabled:opacity-40">
      <IoArrowUp className="text-lg" aria-hidden />
    </button>
    {onCancel && <button type="button" onClick={onCancel} className={linkClass}>取消</button>}
  </form>
}

export function MediaFlowFeedComments({ video, mobileSheet, mobileSheetHeightPx, onClose, patchVideo, loginHref }) {
  const { api, session } = useAuth()
  const path = `/feed/${encodeURIComponent(video.publicId)}/comments`
  const [pages, setPages] = useState({})
  const [expanded, setExpanded] = useState({})
  const [replyTo, setReplyTo] = useState(null)
  const [removeTarget, setRemoveTarget] = useState(null)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)
  const requests = useRef(new Map())
  const attempt = useRef(null)
  const alive = useRef(true)

  const load = useCallback(async (parentId = null, cursor = null) => {
    const key = parentId ?? ROOT
    if (requests.current.has(key) && cursor) return
    requests.current.get(key)?.abort()
    const controller = new AbortController()
    requests.current.set(key, controller)
    setPages(previous => ({ ...previous, [key]: { ...previous[key], pending: true, error: '', failedCursor: null } }))
    const query = new URLSearchParams()
    if (parentId) query.set('parentId', parentId)
    if (cursor) query.set('cursor', cursor)
    try {
      const page = await api(`${path}?${query}`, { signal: controller.signal })
      if (controller.signal.aborted) return
      patchVideo(video.publicId, { commentCount: page.commentCount })
      setPages(previous => {
        const items = cursor ? [...(previous[key]?.items ?? [])] : []
        const seen = new Set(items.map(item => item.id))
        items.push(...page.items.filter(item => !seen.has(item.id)))
        return { ...previous, [key]: { items, nextCursor: page.nextCursor } }
      })
    } catch (failure) {
      if (controller.signal.aborted) return
      setPages(previous => ({ ...previous, [key]: {
        ...previous[key], pending: false, error: errorMessage(failure), failedCursor: cursor,
      } }))
    } finally {
      if (requests.current.get(key) === controller) requests.current.delete(key)
    }
  }, [api, path, patchVideo, video.publicId])

  useEffect(() => {
    alive.current = true
    void load()
    return () => {
      alive.current = false
      for (const controller of requests.current.values()) controller.abort()
      requests.current.clear()
    }
  }, [load])

  async function mutate(action, parentId) {
    if (savingRef.current) return false
    savingRef.current = true
    setSaving(true)
    setError('')
    try {
      const result = await action()
      patchVideo(video.publicId, { commentCount: result.commentCount })
      if (!alive.current) return true
      if (parentId) setExpanded(previous => ({ ...previous, [parentId]: true }))
      await Promise.all(parentId ? [load(), load(parentId)] : [load()])
      return true
    } catch (failure) {
      if (alive.current) setError(errorMessage(failure))
      return false
    } finally {
      savingRef.current = false
      if (alive.current) setSaving(false)
    }
  }

  async function submit(content, parentId = null) {
    if (savingRef.current) return false
    if (attempt.current?.content !== content || attempt.current?.parentId !== parentId) {
      attempt.current = { content, parentId, key: crypto.randomUUID() }
    }
    const { key } = attempt.current
    const success = await mutate(() => api(path, { method: 'POST', key, body: { content, parentId } }), parentId)
    if (success) {
      attempt.current = null
      if (parentId) setReplyTo(null)
    }
    return success
  }

  async function remove() {
    const { id, parentId } = removeTarget
    if (await mutate(() => api(`${path}/${encodeURIComponent(id)}`, { method: 'DELETE' }), parentId)) setRemoveTarget(null)
  }

  function renderPageStatus(parentId = null) {
    const page = pages[parentId ?? ROOT]
    if (!page || page.pending) return <p className="p-3 text-sm text-zinc-300" role="status">加载中…</p>
    if (page.error) return <div className="space-y-1 p-3">
      <p role="alert" className="text-sm text-rose-300">{page.error}</p>
      <button type="button" className={linkClass} onClick={() => void load(parentId, page.failedCursor)}>重试读取</button>
    </div>
    if (page.nextCursor) return <button type="button" className={`${linkClass} p-3`}
      onClick={() => void load(parentId, page.nextCursor)}>{parentId ? '加载更多回复' : '加载更多评论'}</button>
    return null
  }

  const root = pages[ROOT]
  return <FeedCommentsFrame mobileSheet={mobileSheet} mobileSheetHeightPx={mobileSheetHeightPx}
    onClose={onClose} count={video.commentCount ?? 0}>
    <div className="vibely-keep-dark min-h-0 flex-1 overflow-y-auto overscroll-contain px-3">
      {root?.items?.length ? <ul>
        {root.items.map(comment => <li key={comment.id} className="border-b border-white/5">
          <FeedCommentRow comment={comment} linkAuthor={false} formatRelativeTimeVi={formatRelativeTimeVi}
            onReply={session && !comment.deleted ? () => setReplyTo(replyTo === comment.id ? null : comment.id) : undefined}
            onRemove={comment.canDelete ? setRemoveTarget : undefined} />
          {comment.replyCount > 0 && <button type="button" aria-expanded={Boolean(expanded[comment.id])}
            className={`${linkClass} mb-2 ml-12 inline-flex items-center gap-1`} onClick={() => {
              const open = !expanded[comment.id]
              setExpanded(previous => ({ ...previous, [comment.id]: open }))
              if (open) void load(comment.id)
            }}>
            <IoChevronDown aria-hidden />{expanded[comment.id] ? '收起回复' : `查看 ${comment.replyCount} 条回复`}
          </button>}
          {expanded[comment.id] && comment.replyCount > 0 && <div className="ml-12 border-l border-white/10 pl-3">
            <ul>{pages[comment.id]?.items?.map(reply => <li key={reply.id}>
              <FeedCommentRow comment={reply} compact linkAuthor={false} formatRelativeTimeVi={formatRelativeTimeVi}
                onRemove={reply.canDelete ? setRemoveTarget : undefined} />
            </li>)}</ul>
            {renderPageStatus(comment.id)}
          </div>}
          {replyTo === comment.id && <div className="ml-12 pb-3">
            <CommentComposer key={comment.id} reply disabled={saving || comment.deleted}
              onSubmit={content => submit(content, comment.id)} onCancel={() => setReplyTo(null)} />
          </div>}
        </li>)}
      </ul> : root && !root.pending && !root.error ? <FeedCommentsEmptyState compact={mobileSheet} /> : null}
      {renderPageStatus()}
    </div>
    <div className="vibely-keep-dark shrink-0 space-y-2 border-t border-white/10 bg-[#121212] p-3">
      {error && <p className="text-sm text-rose-300" role="alert">{error}</p>}
      {removeTarget && <div className="flex flex-wrap items-center gap-3 text-sm">
        <span>确定删除这条评论？</span>
        <button type="button" disabled={saving} className="font-semibold text-rose-300" onClick={() => void remove()}>确认删除</button>
        <button type="button" disabled={saving} className={linkClass} onClick={() => setRemoveTarget(null)}>取消删除</button>
      </div>}
      {session ? <CommentComposer disabled={saving} onSubmit={submit} /> :
        <Link className="block rounded-md bg-[#fe2c55] p-2 text-center font-semibold text-white" to={loginHref}>登录后评论</Link>}
    </div>
  </FeedCommentsFrame>
}

