import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  IoBanOutline,
  IoChatbubbleOutline,
  IoChevronBack,
  IoClose,
  IoEllipsisHorizontal,
  IoFlagOutline,
  IoPaperPlaneOutline,
  IoAttachOutline,
  IoPlay,
  IoPersonOutline,
  IoTrashOutline,
  IoVolumeHighOutline,
  IoVolumeMuteOutline,
} from "react-icons/io5";
import { LuPin, LuPinOff } from "react-icons/lu";
import { apiClient } from "@/shared/api/client";
import { sendChatAttachment } from "@/features/chat/api/chatApi.js";
import { ChatAttachment } from "@/features/chat/components/ChatAttachment.jsx";
import { ChatAttachmentComposer } from "@/features/chat/components/ChatAttachmentComposer.jsx";
import { CreatorGridShell, GridLoadingState, GridLoginPrompt } from "@/features/feed/components/CreatorGridShell.jsx";
import { isMobileFeedLayout } from "@/features/feed/components/MobileFeedShell.jsx";
import { MobileLoginPrompt, MobilePageShell } from "@/features/feed/components/MobilePageShell.jsx";
import { ActivityPanel } from "@/features/notification/components/ActivityPanel.jsx";
import { buildVideoWatchPath } from "@/features/post/utils/videoPublicId.js";
import { handleSidebarMenuSelect } from "@/shared/utils/sidebarNavigation.js";
import { isEnterKey } from "@/shared/utils/keyboardShortcuts.js";
import { useAuth } from "@/features/auth/hooks/useAuth";
import { useChatInboxBadge } from "@/features/chat/store/ChatInboxBadgeContext.jsx";
import { useVisiblePoll } from "@/mediaflow/useVisiblePoll.js";
import { request as mediaFlow } from "@mediaflow/api";
import { sortChatConversations } from "@/features/chat/utils/chatConversations.js";
import {
  extractImageMessageUrl,
  extractVideoMessageUrl,
  extractVideoMessageCaption,
  extractSharedVideoId,
  extractSharedVideoCaption,
  toConversationPreview,
  formatTime,
  upsertMessage,
  conversationAfterOutgoingMessage,
} from "@/features/chat/utils/chatMessagePreview.js";
import {
  ChatConversationMenuItem,
  CHAT_MENU_ICON_CLASS,
} from "@/features/chat/components/ChatConversationMenuItem.jsx";

const DEFAULT_AVATAR = "/images/users/default-avatar.jpeg";
const attachmentTypes = { "image/jpeg": "image", "image/png": "image", "video/mp4": "video", "application/pdf": "document" };
const attachmentErrors = {
  attachment_mismatch: "文件内容与声明的类型不符，请重新选择。",
  attachment_quota: "未发送的附件已达上限，请稍后重试。",
  chat_locked: "会话接受后才能发送附件。",
  account_unavailable: "对方账号暂时无法收取附件。",
};

export function MessagesPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { token, user, logout, authReady } = useAuth();
  const { refreshChatInboxBadge } = useChatInboxBadge();
  const [searchParams, setSearchParams] = useSearchParams();
  const [mobileLayout, setMobileLayout] = useState(() => isMobileFeedLayout());
  const [inboxTab, setInboxTab] = useState(() => searchParams.get("c") ? "messages" : "activity");
  const initialPreferredConversationIdRef = useRef((() => {
    const n = Number(searchParams.get("c"));
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  })());
  const [loadingConversations, setLoadingConversations] = useState(true);
  const [inboxError, setInboxError] = useState(false);
  const [conversationCursor, setConversationCursor] = useState(null);
  const [messageCursor, setMessageCursor] = useState(null);
  const latestMessage = useRef(0);
  const acknowledgedMessage = useRef(0);
  const expandedInbox = useRef(false);
  const retryMessage = useRef(null);
  const [conversations, setConversations] = useState([]);
  const [activeConversationId, setActiveConversationId] = useState(null);
  const [messages, setMessages] = useState([]);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [draft, setDraft] = useState("");
  const [sendBusy, setSendBusy] = useState(false);
  const [composerNotice, setComposerNotice] = useState("");
  const [listMode, setListMode] = useState("normal");
  const [menuConversationId, setMenuConversationId] = useState(null);
  const [deleteTargetConversationId, setDeleteTargetConversationId] = useState(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [imageBusy, setImageBusy] = useState(false);
  const [activeVideoViewerUrl, setActiveVideoViewerUrl] = useState("");
  const [videoViewerReady, setVideoViewerReady] = useState(false);
  const [videoViewerBuffering, setVideoViewerBuffering] = useState(false);
  const [pendingMediaItems, setPendingMediaItems] = useState([]);
  const [pendingMediaNotice, setPendingMediaNotice] = useState("");
  const [sharedVideoMetaById, setSharedVideoMetaById] = useState({});
  const activeConversationRef = useRef(null);
  const pendingMediaItemsRef = useRef([]);
  const messageScrollRef = useRef(null);
  const messageBottomRef = useRef(null);
  const fileInputRef = useRef(null);

  useEffect(() => {
    document.title = t("messagesPage.pageTitle");
  }, [t]);

  useEffect(() => {
    const mq = window.matchMedia("(max-width: 1023px)");
    const sync = () => setMobileLayout(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);

  const handleSelectMenu = useCallback(
    (id) => handleSidebarMenuSelect(navigate, id, { token, user }),
    [navigate, token, user],
  );

  useEffect(() => {
    activeConversationRef.current = activeConversationId;
  }, [activeConversationId]);

  useEffect(() => {
    setComposerNotice("");
  }, [activeConversationId]);

  useEffect(() => {
    setPendingMediaItems((prev) => {
      prev.forEach((item) => URL.revokeObjectURL(item.previewUrl));
      return [];
    });
    setPendingMediaNotice("");
    setActiveVideoViewerUrl("");
  }, [activeConversationId]);

  useEffect(() => {
    if (!activeVideoViewerUrl) {
      setVideoViewerReady(false);
      setVideoViewerBuffering(false);
      return;
    }
    setVideoViewerReady(false);
    setVideoViewerBuffering(true);
  }, [activeVideoViewerUrl]);

  useEffect(() => {
    pendingMediaItemsRef.current = pendingMediaItems;
  }, [pendingMediaItems]);

  useEffect(() => {
    const ids = Array.from(
      new Set(
        messages
          .map((msg) => extractSharedVideoId(msg?.content))
          .filter((id) => id && !sharedVideoMetaById[id]),
      ),
    );
    if (ids.length === 0) return;
    ids.forEach((id) => {
      mediaFlow("/feed/" + encodeURIComponent(id), {}, token)
        .then((video) => setSharedVideoMetaById((prev) => ({
          ...prev,
          [id]: { thumbnailUrl: String(video?.coverUrl ?? "").trim() },
        })))
        .catch(() => {
          /* noop */
        });
    });
  }, [messages, token, sharedVideoMetaById]);

  useEffect(() => () => {
    pendingMediaItemsRef.current.forEach((item) => URL.revokeObjectURL(item.previewUrl));
  }, []);

  useEffect(() => {
    if (!menuConversationId) return undefined;
    const handleClickAway = () => setMenuConversationId(null);
    window.addEventListener("click", handleClickAway);
    return () => window.removeEventListener("click", handleClickAway);
  }, [menuConversationId]);

  const loadConversations = useCallback(async (signal) => {
    if (!token) return;
    setLoadingConversations(true);
    setInboxError(false);
    try {
      const data = await apiClient.getChatConversations(token, { signal });
      if (signal?.aborted) return;
      const rows = data.items;
      const preferredId = initialPreferredConversationIdRef.current;
      let preferred = rows.find(row => row.id === preferredId);
      if (preferredId && !preferred) {
        preferred = await apiClient.getChatConversation(preferredId, token, signal).catch(() => null);
        if (signal?.aborted) return;
        if (preferred) rows.push(preferred);
      }
      setConversations(rows);
      setConversationCursor(data.nextCursor);
      if (preferred) {
        setActiveConversationId(preferred.id);
        setListMode(preferred.messageRequest ? "requests" : "normal");
      }
    } catch {
      if (!signal?.aborted) setInboxError(true);
    } finally {
      if (!signal?.aborted) setLoadingConversations(false);
    }
  }, [token]);

  const syncActiveConversationMeta = useCallback(async (id, signal) => {
    try {
      const fresh = await apiClient.getChatConversation(id, token, signal);
      if (!signal?.aborted) setConversations(previous => previous.map(row => row.id === id ? fresh : row));
    } catch { /* keep the last known state */ }
  }, [token]);

  useEffect(() => {
    if (!authReady || !token) return undefined;
    const controller = new AbortController();
    expandedInbox.current = false;
    void loadConversations(controller.signal);
    return () => controller.abort();
  }, [authReady, token, loadConversations]);

  async function loadOlderConversations() {
    if (!conversationCursor || loadingConversations) return;
    setLoadingConversations(true);
    setInboxError(false);
    try {
      const data = await apiClient.getChatConversations(token, { cursor: conversationCursor });
      expandedInbox.current = true;
      setConversations(previous => [...previous, ...data.items.filter(row => !previous.some(item => item.id === row.id))]);
      setConversationCursor(data.nextCursor);
    } catch { setInboxError(true); }
    finally { setLoadingConversations(false); }
  }

  useVisiblePoll(authReady && token ? token : null, 4000, async signal => {
    if (loadingConversations) return;
    const data = await apiClient.getChatConversations(token, { signal });
    if (signal.aborted) return;
    const current = activeConversationRef.current;
    const rows = data.items;
    if (current && !rows.some(row => row.id === current)) {
      const row = await apiClient.getChatConversation(current, token, signal).catch(() => null);
      if (row) rows.push(row);
    }
    if (signal.aborted) return;
    setInboxError(false);
    setConversations(previous => expandedInbox.current
      ? [...rows, ...previous.filter(row => data.nextCursor && row.id <= data.nextCursor && !rows.some(item => item.id === row.id))]
      : rows);
    if (!expandedInbox.current) setConversationCursor(data.nextCursor);
  }, { immediate: false });

  const markRead = useCallback(async (id, through) => {
    if (through <= acknowledgedMessage.current) return;
    await apiClient.markChatConversationRead(id, token, through);
    if (activeConversationRef.current === id) {
      acknowledgedMessage.current = Math.max(acknowledgedMessage.current, through);
      setConversations(previous => previous.map(row => row.id === id ? { ...row, unreadCount: 0 } : row));
      void refreshChatInboxBadge();
    }
  }, [refreshChatInboxBadge, token]);

  useEffect(() => {
    if (!activeConversationId || !token) return undefined;
    const controller = new AbortController();
    latestMessage.current = 0;
    acknowledgedMessage.current = 0;
    setMessages([]);
    setMessageCursor(null);
    setMessagesLoading(true);
    apiClient.getChatMessages(activeConversationId, token, { signal: controller.signal }).then(data => {
      if (controller.signal.aborted) return;
      setMessages(data.items);
      setMessageCursor(data.nextCursor);
      latestMessage.current = data.items.at(-1)?.id ?? 0;
      return markRead(activeConversationId, latestMessage.current);
    }).catch(() => {
      if (!controller.signal.aborted) setComposerNotice("暂时无法读取消息。");
    }).finally(() => { if (!controller.signal.aborted) setMessagesLoading(false); });
    return () => controller.abort();
  }, [activeConversationId, token, markRead]);

  useVisiblePoll(activeConversationId && token ? token + ":" + activeConversationId : null, 2000, async signal => {
    if (messagesLoading) return;
    const id = activeConversationId;
    let after = latestMessage.current;
    let more = true;
    while (more && !signal.aborted) {
      const data = await apiClient.getChatMessages(id, token, { after, signal });
      if (signal.aborted || activeConversationRef.current !== id) return;
      if (!data.items.length) { await markRead(id, after); break; }
      setMessages(previous => data.items.reduce(upsertMessage, previous));
      after = data.items.at(-1).id;
      latestMessage.current = Math.max(latestMessage.current, after);
      await markRead(id, after);
      more = data.hasMore;
    }
  }, { immediate: false });

  async function loadOlderMessages() {
    if (!messageCursor || messagesLoading) return;
    const id = activeConversationId;
    try {
      const data = await apiClient.getChatMessages(id, token, { before: messageCursor });
      if (activeConversationRef.current !== id) return;
      setMessages(previous => data.items.reduce(upsertMessage, previous));
      setMessageCursor(data.nextCursor);
    } catch { setComposerNotice("暂时无法读取更早的消息。"); }
  }

  const activeConversation = useMemo(
    () => conversations.find((row) => Number(row.id) === Number(activeConversationId)) ?? null,
    [conversations, activeConversationId],
  );
  const hasBlockingOverlay = Boolean(deleteTargetConversationId || pendingMediaItems.length > 0 || activeVideoViewerUrl);
  const canSendActiveMessage = Boolean(activeConversation?.canSendMessage ?? true);
  const canSendAttachment = Boolean(activeConversation?.canSendAttachment);
  const canAcceptActiveRequest = Boolean(activeConversation?.canAcceptMessageRequest);
  const requestConversations = useMemo(
    () => conversations.filter((row) => Boolean(row?.messageRequest)),
    [conversations],
  );
  const normalConversations = useMemo(
    () =>
      conversations.filter((row) => {
        if (row?.messageRequest) return false;
        const hasRealMessage = Boolean(
          (typeof row?.lastMessage === "string" && row.lastMessage.trim()) ||
          row?.lastMessageAt,
        );
        return hasRealMessage;
      }),
    [conversations],
  );
  const visibleConversations = listMode === "requests" ? requestConversations : normalConversations;

  useEffect(() => {
    if (listMode === "requests" && requestConversations.length === 0) {
      setListMode("normal");
    }
  }, [listMode, requestConversations.length]);

  useEffect(() => {
    if (!hasBlockingOverlay) return undefined;
    const previousBodyOverflow = document.body.style.overflow;
    const previousHtmlOverflow = document.documentElement.style.overflow;
    document.body.style.overflow = "hidden";
    document.documentElement.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousBodyOverflow;
      document.documentElement.style.overflow = previousHtmlOverflow;
    };
  }, [hasBlockingOverlay]);

  useEffect(() => {
    if (!activeConversationId) return;
    queueMicrotask(() => {
      messageBottomRef.current?.scrollIntoView({ block: "end" });
    });
  }, [activeConversationId, messages.at(-1)?.id, messagesLoading]);

  const submitMessage = async (event) => {
    event.preventDefault();
    const text = String(draft ?? "").trim();
    if (!text || !token || !activeConversationId || sendBusy || imageBusy || !canSendActiveMessage) return;
    setSendBusy(true);
    setComposerNotice("");
    try {
      const retry = retryMessage.current;
      const key = retry?.id === activeConversationId && retry?.text === text ? retry.key : crypto.randomUUID();
      retryMessage.current = { id: activeConversationId, text, key };
      const sent = await apiClient.sendChatMessage(activeConversationId, text, token, key);
      retryMessage.current = null;
      if (activeConversationRef.current !== activeConversationId) return;
      setMessages((prev) => upsertMessage(prev, sent));
      setConversations((prev) =>
        sortChatConversations(
          prev.map((conv) =>
            Number(conv.id) === Number(activeConversationId)
              ? conversationAfterOutgoingMessage(conv, sent)
              : conv,
          ),
        ),
      );
      setDraft("");
      await syncActiveConversationMeta(activeConversationId);
    } catch (error) {
      setComposerNotice(error?.message || t("messagesThread.sendFailed"));
    } finally {
      setSendBusy(false);
    }
  };

  const closePendingMediaComposer = () => {
    setPendingMediaItems((prev) => {
      prev.forEach((item) => URL.revokeObjectURL(item.previewUrl));
      return [];
    });
    setPendingMediaNotice("");
  };

  const removePendingAttachment = (item) => {
    setPendingMediaItems(items => items.filter(candidate => candidate !== item));
    URL.revokeObjectURL(item.previewUrl);
    setPendingMediaNotice("");
  };

  const handlePickAttachment = (event) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (!files.length || !token || !activeConversationId || sendBusy || imageBusy || !canSendAttachment) return;
    const accepted = files.filter(file => attachmentTypes[file.type] && file.size > 0 && file.size <= 32 * 1024 * 1024);
    const picked = accepted.slice(0, 8 - pendingMediaItems.length).map(file => ({
      file, kind: attachmentTypes[file.type], previewUrl: file.type === "application/pdf" ? "" : URL.createObjectURL(file),
      attempt: { uploadKey: crypto.randomUUID(), messageKey: crypto.randomUUID() },
    }));
    const error = accepted.length < files.length ? "请选择不超过 32 MiB 的 JPG、PNG、MP4 或 PDF。"
      : picked.length < accepted.length ? "一次最多选择 8 个附件。" : "";
    setPendingMediaItems(items => [...items, ...picked]);
    if (picked.length || pendingMediaItems.length) setPendingMediaNotice(error);
    else setComposerNotice(error);
  };

  const sendPendingAttachments = async () => {
    const conversationId = activeConversationId;
    if (!pendingMediaItems.length || !token || !conversationId || sendBusy || imageBusy || !canSendAttachment) return;
    setImageBusy(true);
    setComposerNotice("");
    setPendingMediaNotice("");
    try {
      for (const item of pendingMediaItems) {
        if (activeConversationRef.current !== conversationId) return;
        const sent = await sendChatAttachment(conversationId, item, token);
        if (activeConversationRef.current !== conversationId) return;
        setMessages(items => upsertMessage(items, sent));
        setConversations(items => sortChatConversations(items.map(conversation =>
          Number(conversation.id) === Number(conversationId) ? conversationAfterOutgoingMessage(conversation, sent) : conversation,
        )));
        removePendingAttachment(item);
      }
    } catch (error) {
      if (activeConversationRef.current === conversationId) {
        setPendingMediaNotice(attachmentErrors[error?.code] || "附件发送失败。再次发送可继续未完成的文件。");
      }
    } finally {
      setImageBusy(false);
    }
  };

  const acceptMessageRequest = async () => {
    if (!token || !activeConversationId || sendBusy) return;
    setSendBusy(true);
    setComposerNotice("");
    try {
      await apiClient.acceptChatMessageRequest(activeConversationId, token);
      setConversations((prev) =>
        prev.map((conv) =>
          Number(conv.id) === Number(activeConversationId)
            ? {
                ...conv,
                messageRequest: false,
                canAcceptMessageRequest: false,
                canSendMessage: true,
                canSendAttachment: true,
              }
            : conv,
        ),
      );
      if (listMode === "requests") {
        setListMode("normal");
      }
    } catch (error) {
      setComposerNotice(error?.message || t("messagesThread.acceptFailed"));
    } finally {
      setSendBusy(false);
    }
  };

  const rejectMessageRequest = async (conversationId) => {
    if (!token || !conversationId || deleteBusy) return;
    const targetId = Number(conversationId);
    setDeleteBusy(true);
    setComposerNotice("");
    try {
      const targetConversation = conversations.find((conv) => Number(conv.id) === targetId);
      if (targetConversation?.canAcceptMessageRequest) {
        await apiClient.rejectChatMessageRequest(targetId, token);
      } else {
        await apiClient.deleteChatConversation(targetId, token);
      }
      setConversations((prev) =>
        prev.filter((conv) => Number(conv.id) !== targetId),
      );
      setMessages([]);
      if (Number(activeConversationId) === targetId) {
        setActiveConversationId(null);
      }
      setMenuConversationId(null);
      setDeleteTargetConversationId(null);
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev);
        next.delete("c");
        return next;
      }, { replace: true });
    } catch (error) {
      setComposerNotice(error?.message || t("messagesThread.deleteRequestFailed"));
    } finally {
      setDeleteBusy(false);
    }
  };

  const togglePinConversation = async (conv) => {
    if (!token || !conv?.id) return;
    const conversationId = Number(conv.id);
    const nextPinned = !conv.pinned;
    setMenuConversationId(null);
    try {
      const updated = nextPinned
        ? await apiClient.pinChatConversation(conversationId, token)
        : await apiClient.unpinChatConversation(conversationId, token);
      setConversations((prev) =>
        sortChatConversations(
          prev.map((row) =>
            Number(row.id) === conversationId
              ? { ...row, ...updated, pinned: nextPinned }
              : row,
          ),
        ),
      );
    } catch (error) {
      setComposerNotice(error?.message || t("messagesThread.pinFailed"));
    }
  };

  const toggleMuteConversation = async (conv) => {
    if (!token || !conv?.id) return;
    const conversationId = Number(conv.id);
    const nextMuted = !conv.muted;
    setMenuConversationId(null);
    try {
      const updated = nextMuted
        ? await apiClient.muteChatConversation(conversationId, token)
        : await apiClient.unmuteChatConversation(conversationId, token);
      setConversations((prev) =>
        prev.map((row) =>
          Number(row.id) === conversationId
            ? { ...row, ...updated, muted: nextMuted }
            : row,
        ),
      );
    } catch (error) {
      setComposerNotice(error?.message || t("messagesThread.muteFailed"));
    }
  };

  if (!token) {
    if (mobileLayout) {
      return (
        <MobilePageShell token={token} user={user} activeNavId="messages" onSelectMenu={handleSelectMenu}>
          <MobileLoginPrompt
            title={t("messagesPage.loginTitle")}
            description={t("messagesPage.loginDescription")}
          />
        </MobilePageShell>
      );
    }
    return (
      <CreatorGridShell activeMenu="messages" token={token} user={user} onLogout={logout} sidebarCollapsed contentFullBleed>
        <GridLoginPrompt
          title={t("messagesPage.loginTitle")}
          description={t("messagesPage.loginDescription")}
        />
      </CreatorGridShell>
    );
  }

  if (!authReady) {
    if (mobileLayout) {
      return (
        <MobilePageShell token={token} user={user} activeNavId="messages" onSelectMenu={handleSelectMenu}>
          <GridLoadingState />
        </MobilePageShell>
      );
    }
    return (
      <CreatorGridShell activeMenu="messages" token={token} user={user} onLogout={logout} sidebarCollapsed contentFullBleed>
        <GridLoadingState />
      </CreatorGridShell>
    );
  }

  const mobileInChat = mobileLayout && inboxTab === "messages" && Boolean(activeConversation);
  const showMobileActivity = mobileLayout && inboxTab === "activity";

  const inboxBody = (
      <div className={`flex min-h-0 flex-1 overflow-hidden bg-black ${mobileLayout ? "flex-col" : "border border-zinc-900"}`}>
        {mobileLayout && !mobileInChat ? (
          <div className="flex shrink-0 border-b border-zinc-900">
            <button
              type="button"
              onClick={() => {
                setInboxTab("activity");
                setActiveConversationId(null);
              }}
              className={`flex-1 cursor-pointer py-3 text-[15px] font-semibold ${
                inboxTab === "activity" ? "border-b-2 border-white text-white" : "text-zinc-500"
              }`}
            >
              {t("messagesPage.notifications")}
            </button>
            <button
              type="button"
              onClick={() => {
                setInboxTab("messages");
                setActiveConversationId(null);
              }}
              className={`flex-1 cursor-pointer py-3 text-[15px] font-semibold ${
                inboxTab === "messages" ? "border-b-2 border-white text-white" : "text-zinc-500"
              }`}
            >
              {t("messagesPage.title")}
            </button>
          </div>
        ) : null}

        {showMobileActivity ? (
          <ActivityPanel fullPage />
        ) : (
        <>
        <aside
          className={`flex shrink-0 flex-col bg-black ${
            mobileLayout
              ? mobileInChat
                ? "hidden"
                : "min-h-0 w-full flex-1"
              : "w-[300px] border-r border-zinc-900"
          }`}
        >
          <div className="border-b border-zinc-900 px-4 py-4">
            {inboxError && <button type="button" onClick={() => void loadConversations()} className="mb-2 block text-sm text-rose-400">读取会话失败，重试</button>}
            {conversationCursor && <button type="button" onClick={() => void loadOlderConversations()} disabled={loadingConversations} className="mb-2 block text-sm text-rose-400">加载更多会话</button>}
            {listMode === "requests" ? (
              <button
                type="button"
                onClick={() => {
                  setListMode("normal");
                  setActiveConversationId(null);
                }}
                className="flex cursor-pointer items-center gap-2 text-[22px] font-semibold text-zinc-100"
              >
                <span className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-zinc-800 text-zinc-300">
                  <IoChevronBack className="h-4 w-4" aria-hidden />
                </span>
                {t("messagesThread.messageRequests")}
              </button>
            ) : mobileLayout ? null : (
              <h1 className="text-[20px] font-semibold text-zinc-100">{t("messagesPage.title")}</h1>
            )}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {listMode !== "requests" && requestConversations.length > 0 ? (
              <button
                type="button"
                onClick={() => {
                  setListMode("requests");
                  setActiveConversationId(null);
                }}
                className="flex w-full cursor-pointer items-center gap-2.5 border-b border-zinc-900 px-4 py-3 text-left transition hover:bg-zinc-900/40"
              >
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-indigo-300/60">
                  <IoChatbubbleOutline className="h-4 w-4 text-zinc-100" aria-hidden />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-zinc-100">{t("messagesThread.messageRequests")}</p>
                  <p className="truncate text-xs text-zinc-400">
                    {t("messagesThread.requestsCount", { count: requestConversations.length })}
                  </p>
                </div>
              </button>
            ) : null}
            {visibleConversations.length === 0 ? (
              listMode === "requests" ? (
                <div className="border-b border-zinc-900 px-4 py-3">
                  <div className="flex items-center gap-2.5">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-zinc-700 bg-zinc-900 text-zinc-500">
                      <IoPersonOutline className="h-5 w-5" aria-hidden />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium leading-5 text-zinc-200">{t("messagesPage.emptyList")}</p>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="border-b border-zinc-900 px-4 py-3">
                  <div className="flex items-center gap-2.5">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-zinc-700 bg-zinc-900 text-zinc-500">
                      <IoPersonOutline className="h-5 w-5" aria-hidden />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium leading-5 text-zinc-200">{t("messagesPage.emptyList")}</p>
                    </div>
                  </div>
                </div>
              )
            ) : (
              visibleConversations.map((conv) => {
                const active = Number(conv.id) === Number(activeConversationId);
                return (
                  <div
                    key={conv.id}
                    onClick={() => setActiveConversationId(conv.id)}
                    className={`group w-full cursor-pointer border-b border-zinc-900 px-4 py-3 text-left transition ${
                      active ? "bg-zinc-900/80" : "hover:bg-zinc-900/40"
                    }`}
                  >
                    <div className="flex items-start gap-2.5">
                      <img
                        src={conv.peerAvatarUrl || DEFAULT_AVATAR}
                        alt=""
                        className="mt-0.5 h-9 w-9 shrink-0 rounded-full object-cover"
                        referrerPolicy="no-referrer"
                        onError={(e) => {
                          e.currentTarget.src = DEFAULT_AVATAR;
                        }}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="relative flex items-center justify-between gap-3">
                          <div className="flex min-w-0 items-center gap-1">
                            <p className="truncate text-sm font-semibold text-zinc-100">
                              {conv.peerDisplayName || conv.peerUsername || t("messagesThread.userFallback")}
                            </p>
                            {conv.pinned ? (
                              <LuPin
                                className="h-3 w-3 shrink-0 -rotate-45 text-zinc-500"
                                aria-label={t("messagesThread.pinnedAria")}
                              />
                            ) : null}
                            {conv.muted ? (
                              <IoVolumeMuteOutline
                                className="h-3.5 w-3.5 shrink-0 text-zinc-500"
                                aria-label={t("messagesThread.mutedAria")}
                              />
                            ) : null}
                          </div>
                          <button
                            type="button"
                            onClick={(event) => {
                              event.stopPropagation();
                              setMenuConversationId((prev) => (Number(prev) === Number(conv.id) ? null : conv.id));
                            }}
                            className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-full text-zinc-200 transition hover:bg-zinc-800 hover:text-white"
                            aria-label={t("messagesThread.openMenuAria")}
                          >
                            <IoEllipsisHorizontal
                              className="mt-[-2px] h-5 w-5 text-zinc-200"
                              aria-hidden
                            />
                          </button>
                          {Number(menuConversationId) === Number(conv.id) ? (
                            <div
                              className="absolute right-0 top-7 z-20 w-52 rounded-xl border border-zinc-700 bg-zinc-800/95 p-1.5 shadow-2xl shadow-black/60"
                              onClick={(event) => event.stopPropagation()}
                            >
                              <div className="absolute -top-2 right-3 h-0 w-0 border-b-8 border-l-8 border-r-8 border-b-zinc-700 border-l-transparent border-r-transparent" />
                              <div className="absolute top-[-7px] right-3 h-0 w-0 border-b-[7px] border-l-[7px] border-r-[7px] border-b-zinc-800 border-l-transparent border-r-transparent" />
                              <ChatConversationMenuItem
                                icon={
                                  conv.muted ? (
                                    <IoVolumeHighOutline className={CHAT_MENU_ICON_CLASS} aria-hidden />
                                  ) : (
                                    <IoVolumeMuteOutline className={CHAT_MENU_ICON_CLASS} aria-hidden />
                                  )
                                }
                                label={conv.muted ? t("messagesThread.unmute") : t("messagesThread.mute")}
                                onClick={() => toggleMuteConversation(conv)}
                              />
                              <ChatConversationMenuItem
                                icon={
                                  conv.pinned ? (
                                    <LuPinOff className={CHAT_MENU_ICON_CLASS} aria-hidden />
                                  ) : (
                                    <LuPin className={`${CHAT_MENU_ICON_CLASS} -rotate-45`} aria-hidden />
                                  )
                                }
                                label={conv.pinned ? t("messagesThread.unpin") : t("messagesThread.pin")}
                                onClick={() => togglePinConversation(conv)}
                              />
                              <ChatConversationMenuItem
                                icon={<IoFlagOutline className={CHAT_MENU_ICON_CLASS} aria-hidden />}
                                label={t("messagesThread.report")}
                                disabled
                              />
                              <ChatConversationMenuItem
                                icon={<IoBanOutline className={CHAT_MENU_ICON_CLASS} aria-hidden />}
                                label={t("messagesThread.block")}
                                disabled
                              />
                              <ChatConversationMenuItem
                                icon={<IoTrashOutline className={CHAT_MENU_ICON_CLASS} aria-hidden />}
                                label={t("messagesThread.delete")}
                                danger
                                onClick={() => {
                                  setDeleteTargetConversationId(conv.id);
                                  setMenuConversationId(null);
                                }}
                              />
                            </div>
                          ) : null}
                        </div>
                        <div className="mt-1 flex items-center">
                          <div className="min-w-0 flex items-center gap-1.5">
                            <p className="truncate text-xs text-zinc-400">
                              {toConversationPreview(conv.lastMessage)}
                            </p>
                            <span className="shrink-0 text-[11px] text-zinc-500">
                              {formatTime(conv.lastMessageAt)}
                            </span>
                          </div>
                          <div className="ml-2 flex shrink-0 items-center gap-1.5">
                            {Number(conv.unreadCount ?? 0) > 0 ? (
                              <span className="inline-flex min-w-5 items-center justify-center rounded-full bg-red-600 px-1.5 text-[10px] font-semibold text-white">
                                {conv.unreadCount}
                              </span>
                            ) : null}
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </aside>

        <section
          className={`flex min-h-0 flex-col bg-black ${
            mobileLayout ? (mobileInChat ? "min-h-0 flex-1" : "hidden") : "min-h-0 flex-1"
          }`}
        >
          {!activeConversation ? (
            !mobileLayout ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-4 px-6 text-center text-zinc-500">
              <IoChatbubbleOutline className="h-16 w-16 text-zinc-800" aria-hidden />
              {listMode !== "requests" ? (
                <p>{t("messagesPage.selectConversation")}</p>
              ) : null}
            </div>
            ) : null
          ) : (
            <>
              <div className="border-b border-zinc-900 px-4 py-3">
                <div className="flex items-center gap-2.5">
                  {mobileLayout ? (
                    <button
                      type="button"
                      onClick={() => setActiveConversationId(null)}
                      className="mr-1 flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-full text-xl text-zinc-100"
                      aria-label={t("messagesThread.backToList")}
                    >
                      <IoChevronBack aria-hidden />
                    </button>
                  ) : null}
                  <img
                    src={activeConversation.peerAvatarUrl || DEFAULT_AVATAR}
                    alt=""
                    className="h-9 w-9 shrink-0 rounded-full object-cover"
                    referrerPolicy="no-referrer"
                    onError={(e) => {
                      e.currentTarget.src = DEFAULT_AVATAR;
                    }}
                  />
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-zinc-100">
                      {activeConversation.peerDisplayName || activeConversation.peerUsername}
                    </p>
                    {activeConversation.peerUsername ? (
                      <Link
                        to={`/@${encodeURIComponent(activeConversation.peerUsername)}`}
                        className="text-xs text-zinc-500 hover:text-zinc-300"
                      >
                        @{activeConversation.peerUsername}
                      </Link>
                    ) : null}
                  </div>
                </div>
              </div>
              <div ref={messageScrollRef} className="scrollbar-none min-h-0 flex-1 overflow-y-auto bg-black px-4 py-4">
                {messageCursor && <button type="button" onClick={() => void loadOlderMessages()} className="mb-3 text-sm text-rose-400">加载更早的消息</button>}
                {messagesLoading ? (
                  <p className="text-sm text-zinc-500">{t("messagesThread.loadingMessages")}</p>
                ) : messages.length === 0 ? (
                  <div className="flex h-full flex-col items-center justify-center gap-3 text-zinc-500">
                    <IoChatbubbleOutline className="h-14 w-14 text-zinc-800" aria-hidden />
                    <p className="text-sm">{t("messagesPage.emptyThread")}</p>
                  </div>
                ) : (
                  <div className="flex min-h-full flex-col justify-end">
                    <div className="space-y-2">
                    {messages.map((msg) => {
                      const mine =
                        msg.senderId != null && user?.id != null
                          ? String(msg.senderId) === String(user.id)
                          : Boolean(msg.mine);
                      const imageUrl =
                        msg.mediaType === "IMAGE"
                          ? msg.mediaUrl
                          : extractImageMessageUrl(msg.content);
                      const directVideoUrl =
                        msg.mediaType === "VIDEO"
                          ? msg.mediaUrl
                          : extractVideoMessageUrl(msg.content);
                      const directVideoCaption =
                        msg.mediaType === "VIDEO"
                          ? String(msg.mediaCaption ?? "").trim()
                          : extractVideoMessageCaption(msg.content);
                      const sharedVideoId = extractSharedVideoId(msg.content);
                      const sharedWatchPath = buildVideoWatchPath(sharedVideoId);
                      const thumbnail = sharedWatchPath ? sharedVideoMetaById[sharedVideoId]?.thumbnailUrl : "";
                      const sharedVideoCaption = extractSharedVideoCaption(msg.content);
                      const videoCaption = directVideoCaption || sharedVideoCaption;
                      return (
                        <div key={msg.id} className="space-y-1">
                          <div className="flex justify-center">
                            <span className="text-[10px] text-zinc-600">{formatTime(msg.createdAt)}</span>
                          </div>
                          <div className={`flex items-end gap-2 ${mine ? "justify-end" : "justify-start"}`}>
                            {!mine ? (
                              <img
                                src={activeConversation.peerAvatarUrl || DEFAULT_AVATAR}
                                alt=""
                                className="h-6 w-6 shrink-0 rounded-full object-cover"
                                referrerPolicy="no-referrer"
                                onError={(e) => {
                                  e.currentTarget.src = DEFAULT_AVATAR;
                                }}
                              />
                            ) : null}
                            {msg.attachment ? (
                              <ChatAttachment thread={activeConversationId} file={msg.attachment} token={token} />
                            ) : directVideoUrl || sharedWatchPath ? (
                              <div className={`w-fit max-w-88 ${mine ? "ml-auto" : "mr-auto"}`}>
                                {directVideoUrl ? (
                                  <button
                                    type="button"
                                    onClick={() => setActiveVideoViewerUrl(directVideoUrl)}
                                    className="relative block cursor-pointer overflow-hidden rounded-xl bg-black"
                                    aria-label={t("messagesThread.openVideoAria")}
                                  >
                                    <video
                                      src={directVideoUrl}
                                      className="h-44 w-36 object-cover"
                                      preload="metadata"
                                      muted
                                      playsInline
                                    />
                                    <span className="absolute inset-0 flex items-center justify-center bg-black/10">
                                      <span className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-black/45 text-white">
                                        <IoPlay className="ml-0.5 h-5 w-5" aria-hidden />
                                      </span>
                                    </span>
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => navigate(sharedWatchPath, { state: { mediaFlowSource: "share" } })}
                                    className="relative block h-44 w-36 cursor-pointer overflow-hidden rounded-xl bg-zinc-900"
                                    aria-label={t("messagesThread.openSharedVideoAria")}
                                  >
                                    {thumbnail && (
                                      <img
                                        src={thumbnail}
                                        alt=""
                                        className="size-full object-cover"
                                        referrerPolicy="no-referrer"
                                      />
                                    )}
                                    <span className="absolute inset-0 flex items-center justify-center bg-black/10">
                                      <span className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-black/45 text-white">
                                        <IoPlay className="ml-0.5 h-5 w-5" aria-hidden />
                                      </span>
                                    </span>
                                  </button>
                                )}
                                {videoCaption ? (
                                  <div
                                    className={`mt-1 w-fit max-w-88 rounded-2xl px-3 py-2 text-sm leading-5 ${
                                      mine
                                        ? "rounded-br-md bg-sky-500 text-white"
                                        : "rounded-bl-md bg-zinc-800 text-zinc-100"
                                    } ${mine ? "ml-auto" : "mr-auto"}`}
                                  >
                                    <p className="whitespace-pre-wrap wrap-break-word">{videoCaption}</p>
                                  </div>
                                ) : null}
                              </div>
                            ) : (
                              <div
                                className={`w-fit max-w-88 rounded-2xl text-sm leading-5 ${
                                  mine
                                    ? "rounded-br-md bg-sky-500 text-white"
                                    : "rounded-bl-md bg-zinc-800 text-zinc-100"
                                } ${imageUrl ? "overflow-hidden" : "px-3 py-2"}`}
                              >
                                {imageUrl ? (
                                  <img
                                    src={imageUrl}
                                    alt={t("messagesThread.sentImageAlt")}
                                    className="max-h-72 w-full max-w-72 rounded-xl object-cover"
                                    referrerPolicy="no-referrer"
                                    loading="lazy"
                                  />
                                ) : (
                                  <p className="whitespace-pre-wrap wrap-break-word">{msg.content}</p>
                                )}
                              </div>
                            )}
                            {mine ? (
                              <img
                                src={user?.avatarUrl || DEFAULT_AVATAR}
                                alt=""
                                className="h-6 w-6 shrink-0 rounded-full object-cover"
                                referrerPolicy="no-referrer"
                                onError={(e) => {
                                  e.currentTarget.src = DEFAULT_AVATAR;
                                }}
                              />
                            ) : null}
                          </div>
                        </div>
                      );
                    })}
                    </div>
                    <div ref={messageBottomRef} />
                  </div>
                )}
              </div>
              {canAcceptActiveRequest ? (
                <div className="border-t border-zinc-900 bg-zinc-950">
                  <div className="border-b border-zinc-900 px-4 py-3 text-center">
                    <p className="text-sm font-semibold text-zinc-100">
                      {t("messagesThread.wantsToMessage", { name: activeConversation.peerDisplayName || activeConversation.peerUsername })}
                    </p>
                    <p className="mt-1 text-xs text-zinc-400">
                      {t("messagesThread.requestHint")}
                    </p>
                  </div>
                  <div className="flex items-center justify-center gap-10 px-4 py-3">
                    <button
                      type="button"
                      onClick={() => setDeleteTargetConversationId(activeConversationId)}
                      disabled={sendBusy}
                      className="cursor-pointer text-sm text-zinc-400 transition hover:text-zinc-200 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {t("messagesThread.delete")}
                    </button>
                    <button
                      type="button"
                      onClick={acceptMessageRequest}
                      disabled={sendBusy}
                      className="cursor-pointer text-sm font-semibold text-zinc-100 transition hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {t("messagesThread.accept")}
                    </button>
                  </div>
                </div>
              ) : (
                <form onSubmit={submitMessage} className="border-t border-zinc-900 bg-black px-3 py-2.5">
                  {composerNotice ? (
                    <p className="pb-2 text-xs text-red-400">{composerNotice}</p>
                  ) : null}
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/jpeg,image/png,video/mp4,application/pdf"
                    multiple
                    className="hidden"
                    onChange={handlePickAttachment}
                  />
                  <div className="flex items-center gap-2">
                    <button type="button" aria-label="添加附件" disabled={!canSendAttachment || sendBusy || imageBusy}
                      onClick={() => fileInputRef.current?.click()}
                      className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-zinc-700 text-zinc-200 hover:bg-zinc-800 disabled:opacity-40">
                      <IoAttachOutline className="text-xl" aria-hidden />
                    </button>
                    <input
                      value={draft}
                      aria-label="私信内容"
                      maxLength={1000}
                      onChange={(e) => {
                        setDraft(e.target.value);
                        if (composerNotice) setComposerNotice("");
                      }}
                      placeholder={t("messagesThread.placeholder")}
                      disabled={!canSendActiveMessage}
                      className="h-10 flex-1 rounded-full border border-zinc-800 bg-zinc-900 px-4 text-sm text-zinc-100 outline-none ring-0 placeholder:text-zinc-500 focus:border-zinc-600 disabled:cursor-not-allowed disabled:opacity-60"
                      onKeyDown={(e) => {
                        if (!isEnterKey(e) || e.nativeEvent.isComposing || e.shiftKey) return
                        e.preventDefault()
                        void submitMessage(e)
                      }}
                    />
                    <button
                      type="submit"
                      aria-label="发送消息"
                      disabled={sendBusy || imageBusy || !draft.trim() || !canSendActiveMessage}
                      className="inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-full bg-[#fe2c55] text-white transition hover:bg-[#c9153b] disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <IoPaperPlaneOutline className="h-4 w-4" aria-hidden />
                    </button>
                  </div>
                </form>
              )}
            </>
          )}
        </section>
        </>
        )}
      </div>
  );

  const attachmentComposer = <ChatAttachmentComposer items={pendingMediaItems} error={pendingMediaNotice}
    busy={imageBusy} onClose={closePendingMediaComposer} onRemove={removePendingAttachment}
    onPick={() => fileInputRef.current?.click()} onSend={sendPendingAttachments} />;

  if (mobileLayout) {
    return (
      <>
        <MobilePageShell token={token} user={user} activeNavId="messages" onSelectMenu={handleSelectMenu}>
          {inboxBody}
        </MobilePageShell>
        {deleteTargetConversationId ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 px-4">
          <div className="w-full max-w-[380px] rounded-xl bg-zinc-900 p-6 shadow-2xl shadow-black/60">
            <h3 className="text-center text-[30px] font-bold text-zinc-100">{t("messagesThread.deleteMessageTitle")}</h3>
            <p className="mt-3 text-center text-sm text-zinc-400">
              {t("messagesThread.deleteMessageHint")}
            </p>
            <div className="mt-6 flex items-center gap-2">
              <button
                type="button"
                onClick={() => setDeleteTargetConversationId(null)}
                disabled={deleteBusy}
                className="h-11 flex-1 cursor-pointer rounded-md bg-zinc-800 text-sm font-medium text-zinc-200 transition hover:bg-zinc-700 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {t("messagesThread.cancel")}
              </button>
              <button
                type="button"
                onClick={() => rejectMessageRequest(deleteTargetConversationId)}
                disabled={deleteBusy}
                className="h-11 flex-1 cursor-pointer rounded-md bg-[#fe2c55] text-sm font-semibold text-white transition hover:bg-[#da2448] disabled:cursor-not-allowed disabled:opacity-60"
              >
                {deleteBusy ? t("messagesThread.deleting") : t("messagesThread.delete")}
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {attachmentComposer}
      {activeVideoViewerUrl ? (
        <div
          className="fixed inset-0 z-70 flex items-center justify-center bg-black/75 px-4"
          onClick={() => setActiveVideoViewerUrl("")}
        >
          <div
            className="relative w-full max-w-4xl"
            onClick={(event) => event.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => setActiveVideoViewerUrl("")}
              className="absolute -top-11 right-0 inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-full bg-zinc-900/90 text-zinc-100 transition hover:bg-zinc-800"
              aria-label={t("messagesThread.closeVideoView")}
            >
              <IoClose className="h-5 w-5" aria-hidden />
            </button>
            <div className="relative">
              {!videoViewerReady || videoViewerBuffering ? (
                <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 rounded-xl bg-[#070911]">
                  <div className="h-10 w-10 rounded-full border-2 border-white/20 border-t-[#fe2c55] animate-spin" />
                  <p className="text-sm font-medium text-zinc-300">{t("messagesThread.loading")}</p>
                </div>
              ) : null}
              <video
                src={activeVideoViewerUrl}
                autoPlay
                controlsList="nodownload noplaybackrate nofullscreen noremoteplayback"
                disablePictureInPicture
                className={`watch-video-el max-h-[78vh] w-full rounded-xl ${videoViewerReady && !videoViewerBuffering ? "bg-transparent opacity-100" : "bg-zinc-900 opacity-0"} transition-opacity duration-200`}
                preload="metadata"
                onLoadedData={() => {
                  setVideoViewerReady(true);
                  setVideoViewerBuffering(false);
                }}
                onCanPlay={() => {
                  setVideoViewerReady(true);
                  setVideoViewerBuffering(false);
                }}
                onPlaying={() => setVideoViewerBuffering(false)}
                onWaiting={() => setVideoViewerBuffering(true)}
                onStalled={() => setVideoViewerBuffering(true)}
                onError={() => {
                  setVideoViewerReady(true);
                  setVideoViewerBuffering(false);
                }}
              />
            </div>
          </div>
        </div>
      ) : null}
      </>
    );
  }

  return (
    <CreatorGridShell activeMenu="messages" token={token} user={user} onLogout={logout} sidebarCollapsed contentFullBleed>
      {inboxBody}
      {deleteTargetConversationId ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 px-4">
          <div className="w-full max-w-[380px] rounded-xl bg-zinc-900 p-6 shadow-2xl shadow-black/60">
            <h3 className="text-center text-[30px] font-bold text-zinc-100">{t("messagesThread.deleteMessageTitle")}</h3>
            <p className="mt-3 text-center text-sm text-zinc-400">
              {t("messagesThread.deleteMessageHint")}
            </p>
            <div className="mt-6 flex items-center gap-2">
              <button
                type="button"
                onClick={() => setDeleteTargetConversationId(null)}
                disabled={deleteBusy}
                className="h-11 flex-1 cursor-pointer rounded-md bg-zinc-800 text-sm font-medium text-zinc-200 transition hover:bg-zinc-700 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {t("messagesThread.cancel")}
              </button>
              <button
                type="button"
                onClick={() => rejectMessageRequest(deleteTargetConversationId)}
                disabled={deleteBusy}
                className="h-11 flex-1 cursor-pointer rounded-md bg-[#fe2c55] text-sm font-semibold text-white transition hover:bg-[#da2448] disabled:cursor-not-allowed disabled:opacity-60"
              >
                {deleteBusy ? t("messagesThread.deleting") : t("messagesThread.delete")}
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {attachmentComposer}
      {activeVideoViewerUrl ? (
        <div
          className="fixed inset-0 z-70 flex items-center justify-center bg-black/75 px-4"
          onClick={() => setActiveVideoViewerUrl("")}
        >
          <div
            className="relative w-full max-w-4xl"
            onClick={(event) => event.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => setActiveVideoViewerUrl("")}
              className="absolute -top-11 right-0 inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-full bg-zinc-900/90 text-zinc-100 transition hover:bg-zinc-800"
              aria-label={t("messagesThread.closeVideoView")}
            >
              <IoClose className="h-5 w-5" aria-hidden />
            </button>
            <div className="relative">
              {!videoViewerReady || videoViewerBuffering ? (
                <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 rounded-xl bg-[#070911]">
                  <div className="h-10 w-10 rounded-full border-2 border-white/20 border-t-[#fe2c55] animate-spin" />
                  <p className="text-sm font-medium text-zinc-300">{t("messagesThread.loading")}</p>
                </div>
              ) : null}
              <video
                src={activeVideoViewerUrl}
                autoPlay
                controlsList="nodownload noplaybackrate nofullscreen noremoteplayback"
                disablePictureInPicture
                className={`watch-video-el max-h-[78vh] w-full rounded-xl ${videoViewerReady && !videoViewerBuffering ? "bg-transparent opacity-100" : "bg-zinc-900 opacity-0"} transition-opacity duration-200`}
                preload="metadata"
                onLoadedData={() => {
                  setVideoViewerReady(true);
                  setVideoViewerBuffering(false);
                }}
                onCanPlay={() => {
                  setVideoViewerReady(true);
                  setVideoViewerBuffering(false);
                }}
                onPlaying={() => setVideoViewerBuffering(false)}
                onWaiting={() => setVideoViewerBuffering(true)}
                onStalled={() => setVideoViewerBuffering(true)}
                onError={() => {
                  setVideoViewerReady(true);
                  setVideoViewerBuffering(false);
                }}
              />
            </div>
          </div>
        </div>
      ) : null}
    </CreatorGridShell>
  );
}

export default MessagesPage;
