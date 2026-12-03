import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import {
  IoChatbubbleEllipsesOutline,
  IoChevronDown,
  IoFilterOutline,
  IoHeart,
  IoHeartOutline,
  IoSearchOutline,
  IoTrashOutline,
  IoVideocamOutline,
} from "react-icons/io5";
import { apiClient } from "@/shared/api/client";
import { StudioLayout } from "@/features/studio/components/StudioLayout";
import { StudioCommentDateRangePicker } from "@/features/studio/components/StudioCommentDateRangePicker";
import { useAuth } from "@/features/auth/hooks/useAuth";

const PAGE_SIZE = 20;

const STATUS_OPTIONS = [
  { id: "all", labelKey: "studio.comments.statusAll" },
  { id: "unreplied", labelKey: "studio.comments.statusUnreplied" },
  { id: "replied", labelKey: "studio.comments.statusReplied" },
];

const POSTED_BY_OPTIONS = [
  { id: "all", labelKey: "studio.comments.postedByAll" },
  { id: "followers", labelKey: "studio.comments.postedByFollowers" },
  { id: "non_followers", labelKey: "studio.comments.postedByNonFollowers" },
];

const FOLLOWER_BANDS = [
  { id: "lt5k", label: "< 5K" },
  { id: "5k10k", label: "5K – 10K" },
  { id: "10k100k", label: "10K – 100K" },
  { id: "gte100k", label: "≥ 100K" },
];

function formatCount(n) {
  const v = Math.max(0, Number(n) || 0);
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(1).replace(/\.0$/, "")}K`;
  return String(v);
}

function FilterMenu({ label, options, value, onChange }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const wrapRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const onDocClick = (e) => {
      if (!wrapRef.current?.contains(e.target)) setOpen(false);
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [open]);

  const current = options.find((o) => o.id === value) ?? options[0];

  return (
    <div className="relative" ref={wrapRef}>
      <button
        type="button"
        aria-label={label}
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium transition ${
          value === options[0].id
            ? "border-zinc-700 bg-zinc-900 text-zinc-300 hover:bg-zinc-800"
            : "border-zinc-500 bg-zinc-800 text-white"
        }`}
      >
        <IoFilterOutline className="text-sm text-zinc-400" aria-hidden />
        {t(current.labelKey)}
        <IoChevronDown className="text-zinc-500" aria-hidden />
      </button>
      {open ? (
        <div className="absolute left-0 z-30 mt-1 min-w-[200px] overflow-hidden rounded-lg border border-zinc-700 bg-zinc-900 py-1 shadow-xl">
          {options.map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => {
                onChange(opt.id);
                setOpen(false);
              }}
              className={`block w-full cursor-pointer px-3 py-2 text-left text-xs ${
                opt.id === value
                  ? "bg-zinc-800 text-white"
                  : "text-zinc-300 hover:bg-zinc-800"
              }`}
            >
              {t(opt.labelKey)}
              {opt.id === value ? " ✓" : ""}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function FollowerBandMenu({ value, onApply }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(value);
  const wrapRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    setDraft(value);
    const onDocClick = (e) => {
      if (!wrapRef.current?.contains(e.target)) setOpen(false);
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [open, value]);

  const toggle = (id) => {
    setDraft((current) =>
      current.includes(id)
        ? current.filter((band) => band !== id)
        : [...current, id],
    );
  };

  return (
    <div className="relative" ref={wrapRef}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium transition ${
          value.length
            ? "border-zinc-500 bg-zinc-800 text-white"
            : "border-zinc-700 bg-zinc-900 text-zinc-300 hover:bg-zinc-800"
        }`}
      >
        <IoFilterOutline className="text-sm text-zinc-400" aria-hidden />
        粉丝数
        <IoChevronDown className="text-zinc-500" aria-hidden />
      </button>
      {open ? (
        <div className="absolute left-0 z-30 mt-1 w-52 overflow-hidden rounded-lg border border-zinc-700 bg-zinc-900 shadow-xl">
          <div className="space-y-0.5 p-2">
            {FOLLOWER_BANDS.map((band) => (
              <label
                key={band.id}
                className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-xs text-zinc-300 hover:bg-zinc-800"
              >
                <input
                  type="checkbox"
                  checked={draft.includes(band.id)}
                  onChange={() => toggle(band.id)}
                  className="h-3.5 w-3.5 accent-[#fe2c55]"
                />
                {band.label}
              </label>
            ))}
          </div>
          <div className="flex gap-2 border-t border-zinc-800 p-2">
            <button
              type="button"
              onClick={() => setDraft([])}
              className="flex-1 cursor-pointer rounded-md border border-zinc-700 py-1.5 text-xs text-zinc-300 hover:bg-zinc-800"
            >
              清空
            </button>
            <button
              type="button"
              onClick={() => {
                onApply(draft);
                setOpen(false);
              }}
              className="flex-1 cursor-pointer rounded-md bg-[#fe2c55] py-1.5 text-xs font-semibold text-white hover:bg-[#ff506d]"
            >
              应用
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function EmptyState({ filtered }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col items-center justify-center px-4 py-24">
      <div className="flex w-full max-w-[220px] items-start gap-3 opacity-40">
        <span className="h-10 w-10 shrink-0 rounded-full bg-zinc-800" />
        <span className="flex-1 space-y-2 pt-1">
          <span className="block h-2.5 w-full rounded bg-zinc-800" />
          <span className="block h-2.5 w-3/4 rounded bg-zinc-800" />
        </span>
      </div>
      <p className="mt-6 text-sm text-zinc-500">
        {filtered
          ? t("studio.comments.emptyFiltered")
          : t("studio.comments.empty")}
      </p>
    </div>
  );
}

const commentTime = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short' });

function dateInstant(value, followingDay = false) {
  if (!value) return undefined;
  const instant = new Date(value + 'T00:00:00');
  if (followingDay) instant.setDate(instant.getDate() + 1);
  return instant.toISOString();
}

function CommentRow({ comment, busy, videoId, thread, onReply, onRemove, onHeart }) {
  const author = comment.displayName || comment.username;
  const workPath = '/vibelystudio/comment/' + comment.videoPublicId;
  const threadId = comment.parentCommentId || comment.id;
  return (
    <article className="flex gap-3 px-4 py-4 sm:px-5">
      <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-full bg-zinc-800 text-xs font-semibold text-zinc-400">
        {comment.avatarUrl ? <img className="h-full w-full object-cover" src={comment.avatarUrl} alt="" /> : (author?.slice(0, 1) || '—')}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 text-sm">
          {author ? <Link className="font-semibold hover:underline" to={'/@' + encodeURIComponent(comment.username)}>{author}</Link> :
            <span className="text-zinc-500">此评论已删除</span>}
          {comment.fromCreator && <span className="text-xs font-semibold text-[#fe2c55]">创作者</span>}
          {!comment.deleted && <span className="text-xs text-zinc-500">{formatCount(comment.followerCount)} 位粉丝</span>}
          {comment.repliedByCreator && <span className="text-xs font-semibold text-emerald-600">已回复</span>}
        </div>
        {comment.parentCommentId && <p className="mt-1 text-xs text-zinc-500">
          {comment.parentUsername ? '回复 @' + comment.parentUsername : '回复已删除的评论'}
        </p>}
        {comment.content && <p className="mt-1.5 break-words whitespace-pre-wrap text-sm text-zinc-300">{comment.content}</p>}
        <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
          <time dateTime={comment.createdAt} className="text-zinc-500">{commentTime.format(new Date(comment.createdAt))}</time>
          {comment.canReply && <button type="button" disabled={busy} onClick={() => onReply(comment)}
            className="inline-flex items-center gap-1 font-semibold text-[#fe2c55] disabled:opacity-50">
            <IoChatbubbleEllipsesOutline aria-hidden />回复
          </button>}
          {!comment.deleted && <>
            <button type="button" disabled={busy} aria-label="创作者点赞" aria-pressed={comment.heartedByCreator}
              onClick={() => onHeart(comment)} className={comment.heartedByCreator ? 'text-[#fe2c55]' : 'text-zinc-500'}>
              {comment.heartedByCreator ? <IoHeart aria-hidden /> : <IoHeartOutline aria-hidden />}
            </button>
            <button type="button" disabled={busy} className="inline-flex items-center gap-1 text-zinc-500 hover:text-rose-500"
              onClick={() => onRemove(comment)}><IoTrashOutline aria-hidden />删除</button>
          </>}
          {!thread && (comment.parentCommentId || comment.replyCount > 0) &&
            <Link className="font-semibold hover:underline" to={workPath + '?thread=' + threadId}>
              查看讨论{comment.replyCount > 0 && '（' + comment.replyCount + '）'}
            </Link>}
        </div>
        {!videoId && <Link className="mt-2 inline-flex max-w-full items-center gap-1 text-xs text-zinc-500 hover:underline" to={workPath}>
          <IoVideocamOutline className="shrink-0" aria-hidden /><span className="truncate">{comment.videoTitle}</span>
        </Link>}
      </div>
    </article>
  );
}

function RemoveDialog({ busy, error, onCancel, onConfirm }) {
  const dialog = useRef(null);
  useEffect(() => {
    const node = dialog.current;
    node.showModal();
    return () => node.close();
  }, []);
  return (
    <dialog ref={dialog} aria-labelledby="studio-remove-comment"
      onCancel={event => { event.preventDefault(); if (!busy) onCancel(); }}
      className="inset-0 m-auto w-[min(340px,90vw)] rounded-xl border border-zinc-800 bg-zinc-900 p-5 text-zinc-100 shadow-xl backdrop:bg-black/60">
      <h2 id="studio-remove-comment" className="text-base font-semibold">删除这条评论？</h2>
      <p className="mt-2 text-sm text-zinc-400">评论内容将从作品中隐藏，已有回复继续显示。</p>
      {error && <p role="alert" className="mt-2 text-sm text-rose-500">{error}</p>}
      <div className="mt-5 flex justify-end gap-2 text-sm">
        <button type="button" autoFocus disabled={busy} onClick={onCancel} className="rounded-md border border-zinc-700 px-3 py-1.5">取消</button>
        <button type="button" disabled={busy} onClick={onConfirm} className="rounded-md bg-[#fe2c55] px-3 py-1.5 font-semibold text-white disabled:opacity-50">
          {busy ? '正在删除…' : '确认删除'}
        </button>
      </div>
    </dialog>
  );
}

export function StudioCommentsPage() {
  return <StudioCommentWorkspace />;
}

export function StudioCommentWorkspace({ videoId, thread }) {
  const { t } = useTranslation();
  const { token } = useAuth();
  const [replyStatus, setReplyStatus] = useState('all');
  const [postedBy, setPostedBy] = useState('all');
  const [followerBands, setFollowerBands] = useState([]);
  const [dateRange, setDateRange] = useState({ from: '', to: '' });
  const [sort, setSort] = useState('latest');
  const [query, setQuery] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const activeLoad = useRef(null);

  const [replying, setReplying] = useState(null);
  const [draft, setDraft] = useState('');
  const attempt = useRef(null);
  const [removing, setRemoving] = useState(null);
  const [pending, setPending] = useState(false);
  const [actionError, setActionError] = useState('');
  const [notice, setNotice] = useState('');
  const replyLength = Array.from(draft.trim()).length;

  useEffect(() => {
    const timer = setTimeout(() => setQuery(searchInput.trim()), 350);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const filters = useMemo(() => ({
    videoId, thread, query, replyStatus, postedBy, followerBands: followerBands.join(','),
    from: dateInstant(dateRange.from), until: dateInstant(dateRange.to, true), sort, limit: PAGE_SIZE,
  }), [videoId, thread, query, replyStatus, postedBy, followerBands, dateRange, sort]);

  const load = useCallback(async (cursor) => {
    activeLoad.current?.abort();
    const controller = new AbortController();
    activeLoad.current = controller;
    setLoading(true);
    setError('');
    if (!cursor) setData(null);
    try {
      const page = await apiClient.getStudioComments(token, { ...filters, cursor }, controller.signal);
      if (controller.signal.aborted) return;
      setData(current => cursor ? { ...page, items: [...(current?.items || []), ...page.items] } : page);
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure.status === 404 ? '找不到这条作品。' : '暂时无法读取评论，请重试。');
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [filters, token]);

  useEffect(() => {
    if (!token) return;
    void load();
    return () => activeLoad.current?.abort();
  }, [load, refresh, token]);

  async function mutate(action) {
    setPending(true);
    setActionError('');
    setNotice('');
    try {
      await action();
    } catch (failure) {
      setActionError(failure.status === 404 ? '作品或评论状态已更改，请刷新后重试。'
        : failure.status === 429 ? '操作太频繁，请稍后重试。' : '操作失败，可以重试。');
    } finally {
      setPending(false);
    }
  }

  async function sendReply(event) {
    event.preventDefault();
    const content = draft.trim();
    if (!replying || !replyLength || replyLength > 500 || pending) return;
    const existing = attempt.current;
    const key = existing?.id === replying.id && existing?.content === content ? existing.key : crypto.randomUUID();
    attempt.current = { id: replying.id, content, key };
    await mutate(async () => {
      await apiClient.replyStudioComment(token, replying.videoPublicId, replying.id, content, key);
      attempt.current = null;
      setReplying(null);
      setNotice('已发送回复');
      setRefresh(value => value + 1);
    });
  }

  async function removeComment() {
    if (!removing || pending) return;
    await mutate(async () => {
      await apiClient.removeStudioComment(token, removing.videoPublicId, removing.id);
      if (replying?.id === removing.id) setReplying(null);
      setRemoving(null);
      setNotice('评论已删除');
      setRefresh(value => value + 1);
    });
  }

  async function toggleHeart(comment) {
    if (pending) return;
    await mutate(async () => {
      const result = await apiClient.heartStudioComment(token, comment.videoPublicId, comment.id, !comment.heartedByCreator);
      setData(current => current && { ...current, items: current.items.map(item =>
        item.id === comment.id ? { ...item, heartedByCreator: result.heartedByCreator } : item) });
    });
  }

  const activeFilters = Boolean(query || dateRange.from || dateRange.to || followerBands.length
    || postedBy !== 'all' || replyStatus !== 'all');
  const work = data?.work;

  return (
    <StudioLayout active="comments" hidePageHeader>
      <div className="mx-auto max-w-5xl pb-8">
        {videoId && <div className="mb-3 flex flex-wrap gap-3 text-sm font-semibold">
          <Link to="/vibelystudio/comments" className="hover:underline">全部评论</Link>
          <Link to="/vibelystudio/posts" className="hover:underline">我的作品</Link>
          {thread && <Link to={'/vibelystudio/comment/' + videoId} className="hover:underline">作品全部评论</Link>}
        </div>}
        <div className="mb-4 flex items-center justify-between gap-3">
          <h1 className="text-xl font-bold sm:text-2xl">{videoId ? (thread ? '评论讨论' : '作品评论') : '评论管理'}</h1>
          <button type="button" disabled={loading || pending} onClick={() => setRefresh(value => value + 1)}
            className="rounded-md border border-zinc-700 px-3 py-1.5 text-xs font-semibold disabled:opacity-50">刷新</button>
        </div>
        {work && <div className="mb-4 flex flex-wrap items-center gap-3 rounded-lg border border-zinc-800 bg-zinc-950/50 px-4 py-3">
          <p className="min-w-0 break-words text-sm font-semibold">{work.title}</p>
          <Link className="text-xs font-semibold hover:underline" to={'/vibelystudio/upload/post/' + videoId}>编辑作品</Link>
          {work.published ? <Link className="text-xs font-semibold hover:underline" to={'/watch/' + videoId + '?comments=1'}>在 Feed 中查看</Link> :
            <span className="text-xs text-zinc-500">发布作品后可回复评论</span>}
        </div>}

        <div className="mb-4 flex flex-wrap items-center gap-2">
          {!thread && <>
            <FilterMenu label={t('studio.comments.filterReplyStatus')} options={STATUS_OPTIONS} value={replyStatus} onChange={setReplyStatus} />
            <FilterMenu label={t('studio.comments.filterPoster')} options={POSTED_BY_OPTIONS} value={postedBy} onChange={setPostedBy} />
            <FollowerBandMenu value={followerBands} onApply={setFollowerBands} />
            <StudioCommentDateRangePicker from={dateRange.from} to={dateRange.to} onApply={setDateRange} />
          </>}
          <select aria-label="时间排序" value={sort} onChange={event => setSort(event.target.value)}
            className="rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-xs text-zinc-300">
            <option value="latest">最新优先</option><option value="oldest">最早优先</option>
          </select>
          {!thread && <div className="relative ml-auto w-full sm:w-64">
            <IoSearchOutline className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-zinc-500" aria-hidden />
            <input type="search" aria-label="搜索评论" value={searchInput} maxLength={120}
              onChange={event => setSearchInput(event.target.value)} placeholder="搜索内容、账号或作品标题"
              className="w-full rounded-md border border-zinc-700 bg-zinc-900 py-1.5 pr-3 pl-9 text-sm text-zinc-200 outline-none focus:border-zinc-500" />
          </div>}
        </div>

        {(error || (!removing && actionError)) && <p role="alert" className="mb-3 text-sm text-rose-600">{error || actionError}</p>}
        {notice && <p role="status" className="mb-3 text-sm text-emerald-600">{notice}</p>}
        <section aria-label="评论列表" aria-busy={loading} className="rounded-xl border border-zinc-800 bg-zinc-950/60">
          {loading && !data ? <p className="px-4 py-12 text-center text-sm text-zinc-500">正在读取评论…</p>
            : data?.items.length === 0 ? <EmptyState filtered={activeFilters} />
            : data?.items.map(comment => (
              <div className="border-b border-zinc-800 last:border-b-0" key={comment.id}>
                <CommentRow comment={comment} videoId={videoId} thread={thread} busy={pending || loading}
                  onReply={target => { setReplying(target); setDraft(''); setActionError(''); }}
                  onRemove={target => { setRemoving(target); setActionError(''); }}
                  onHeart={toggleHeart} />
                {replying?.id === comment.id && <form onSubmit={sendReply} className="px-4 pb-4 sm:pl-16">
                  <label className="sr-only" htmlFor="studio-comment-reply">回复内容</label>
                  <textarea id="studio-comment-reply" rows={2} value={draft} autoFocus maxLength={1000} disabled={pending}
                    onChange={event => setDraft(event.target.value)}
                    className="w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-zinc-100" />
                  <div className="mt-2 flex justify-end gap-2 text-xs">
                    <span className="mr-auto text-zinc-500">{replyLength} / 500</span>
                    <button type="button" disabled={pending} onClick={() => setReplying(null)}
                      className="rounded-md border border-zinc-700 px-3 py-1.5">取消</button>
                    <button type="submit" disabled={pending || !replyLength || replyLength > 500}
                      className="rounded-md bg-[#fe2c55] px-3 py-1.5 font-semibold text-white disabled:opacity-50">发送回复</button>
                  </div>
                </form>}
              </div>
            ))}
          {data?.nextCursor && <div className="px-4 py-3 text-center">
            <button type="button" disabled={loading || pending} onClick={() => void load(data.nextCursor)}
              className="rounded-md border border-zinc-700 px-4 py-1.5 text-xs font-semibold disabled:opacity-50">
              {loading ? '正在加载…' : '加载更多'}
            </button>
          </div>}
        </section>
      </div>
      {removing && <RemoveDialog busy={pending} error={actionError} onCancel={() => {
        setRemoving(null);
        setActionError('');
      }} onConfirm={removeComment} />}
    </StudioLayout>
  );
}
