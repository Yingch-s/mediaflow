import React from "react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { apiClient } from "@/shared/api/client";
import { useFeedInteractions } from "@/mediaflow/useFeedInteractions.js";
import { mediaFlowPlaybackSource, useMediaFlowPlaybackView } from "@/mediaflow/playbackTelemetry.js";
import {
  FeedPhoneStage,
  FEED_STAGE_OUTER_WIDTH_CLASS,
} from "@/features/feed/components/FeedPhoneStage";
import { FeedFloatingPlayer } from "@/features/feed/components/FeedFloatingPlayer.jsx";
import {
  isDocumentPipSupported,
  openDocumentPipWindow,
} from "@/features/feed/utils/documentPip.js";
import { FeedCommentsPanel } from "@/features/comment/components/FeedCommentsPanel.jsx";
import { MediaFlowFeedComments } from "@/mediaflow/FeedComments.jsx";
import { ShareLinkDialog } from "@/mediaflow/ShareLinkDialog.jsx";
import {
  computeMobileFeedCommentsLayout,
  isMobileFeedLayout,
  MOBILE_FEED_BOTTOM_NAV_PX,
  MOBILE_FEED_VIDEO_TOP_INSET_PX,
  MobileFeedBottomNav,
  MobileFeedMenuDrawer,
  MobileFeedTopBar,
} from "@/features/feed/components/MobileFeedShell.jsx";
import { MobileFollowingEmptyState } from "@/features/feed/components/MobileFollowingEmptyState.jsx";
import { Sidebar } from "@/shared/components/Sidebar";
import { GuestLoginTrigger } from "@/features/auth/store/GuestAuthUiContext.jsx";
import { VideoShareModal } from "@/features/post/components/VideoShareModal";
import {
  BookmarkCollectionPopover,
  BookmarkSaveToast,
  NewCollectionModal,
} from "@/features/bookmark/components/BookmarkSaveFeedback";
import { usePersistedFeedPlaybackSpeed } from "@/features/feed/hooks/usePersistedFeedPlaybackSpeed.js";
import { usePersistedFeedVideoQuality } from "@/features/feed/hooks/usePersistedFeedVideoQuality.js";
import { usePersistedFeedAutoScroll } from "@/features/feed/hooks/usePersistedFeedAutoScroll.js";
import {
  watchTimeNearPlaythroughEnd,
  watchTimeQualifiesForViewRecord,
} from "@/features/post/utils/watchQualifiesForViewRecord";
import { getVideoDurationSeconds } from "@/features/feed/utils/videoDuration.js";
import {
  resolveViewTrafficAttribution,
  withViewTrafficFields,
} from "@/features/post/utils/viewTrafficAttribution.js";
import { useRapidStepNavigation } from "@/features/feed/hooks/useRapidStepNavigation.js";
import {
  isFutureSchedule,
  readScheduledAt,
} from "@/features/post/utils/videoSchedule.js";
import { formatRelativeTimeVi } from "@/shared/utils/relativeTimeVi.js";
import {
  isSpaceKey,
  shouldHandleGlobalShortcut,
} from "@/shared/utils/keyboardShortcuts.js";
import {
  IoArrowRedo,
  IoBookmark,
  IoChevronDown,
  IoChevronUp,
  IoHeart,
  IoVideocam,
} from "react-icons/io5";
import { FaComment } from "react-icons/fa6";
import { MdOutlineFileUpload } from "react-icons/md";
import { buildShareableVideoUrl } from "@/features/post/utils/shareUrl.js";
import {
  buildVideoWatchPath,
  buildVideoWatchUrl,
  isVideoPublicId,
  normalizeVideoPublicId,
  videoPublicIdOf,
} from "@/features/post/utils/videoPublicId.js";
import { FEED_CONFIG } from "@/features/feed/utils/feedConfig.js";
import { isHlsPlaybackUrl, resolveFeedPlaybackUrl } from "@/features/feed/utils/feedPlayback.js";
import {
  FEED_ACTION_ITEM_CLASS,
  FEED_ROUND_ICON_BUTTON_CLASS,
} from "@/features/feed/utils/feedLayout.js";
import { trimFeedItemsIfNeeded } from "@/features/feed/utils/trimFeedItems.js";
import {
  FEED_NOT_INTERESTED_TOAST_MESSAGE,
  filterNotInterestedVideos,
  markVideoNotInterested,
} from "@/features/feed/utils/feedNotInterestedStorage.js";
import {
  readFeedFollowedAuthorIds,
  writeFeedFollowedAuthorIds,
} from "@/features/follow/utils/feedFollowState.js";
import { handleSidebarMenuSelect } from "@/shared/utils/sidebarNavigation.js";
import { redirectGuestToLogin } from "@/features/auth/utils/guestAuthGate.js";
import { buildProfilePath } from "@/features/profile/utils/buildProfilePath.js";
import { buildMainSidebarMenuItems } from "@/shared/utils/mainSidebarMenuItems.js";
import { recordProfileLastWatchedFromVideo } from "@/features/profile/utils/profileLastWatched.js";
import { sanitizeAvatarUrl } from "@/features/profile/utils/avatarUrl.js";

function formatCompactCount(value) {
  const count = Number(value ?? 0);
  if (count >= 1_000_000) {
    const formatted =
      count >= 10_000_000
        ? (count / 1_000_000).toFixed(0)
        : (count / 1_000_000).toFixed(1);
    return `${formatted.replace(/\.0$/, "")}M`;
  }
  if (count >= 1_000) {
    const formatted =
      count >= 10_000 ? (count / 1_000).toFixed(0) : (count / 1_000).toFixed(1);
    return `${formatted.replace(/\.0$/, "")}K`;
  }
  return String(count);
}

function mergeVideosByPublicId(prev, incoming) {
  const seen = new Set(prev.map((v) => videoPublicIdOf(v)).filter(Boolean));
  const out = [...prev];
  for (const raw of incoming) {
    const item = normalizeVideoItem(raw);
    if (item?.studioDraft) continue;
    const id = videoPublicIdOf(item);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(item);
  }
  return out;
}

/** Avatar tác giả từ API; không dùng pravatar (tránh lệch với hồ sơ thật). */
const FEED_DEFAULT_AUTHOR_AVATAR = "/images/users/default-avatar.jpeg";

function resolveVideoAuthorAvatar(item) {
  return sanitizeAvatarUrl(item?.authorAvatarUrl, FEED_DEFAULT_AUTHOR_AVATAR);
}

const FEED_ROUND_ICON_BUTTON = FEED_ROUND_ICON_BUTTON_CLASS;

function normalizeVideoItem(item) {
  return {
    ...item,
    studioDraft: Boolean(item?.studioDraft),
    authorId: item?.mediaflowPlayback ? item.authorId :
      item?.authorId == null || Number.isNaN(Number(item.authorId))
        ? null
        : Number(item.authorId),
    authorDisplayName:
      item.authorDisplayName != null &&
      String(item.authorDisplayName).trim()
        ? String(item.authorDisplayName).trim()
        : undefined,
    avatarUrl: resolveVideoAuthorAvatar(item),
    isAuthorFollowed: Boolean(item?.followedByViewer || item?.isAuthorFollowed),
    shareCount: Number(item.shareCount ?? 0),
    bookmarkCount: Number(item.bookmarkCount ?? 0),
  };
}

/** Studio drafts must never appear on For You / Following feeds. */
function filterOutStudioDrafts(items) {
  return (Array.isArray(items) ? items : []).filter(
    (video) => !video?.studioDraft,
  );
}

/**
 * Fallback "video của tôi" khi feed rỗng: bỏ cả video hẹn giờ chưa tới hạn,
 * nếu không bài đăng sẽ lên feed trước thời điểm ra mắt.
 */
function filterOutUnpublishedOwnVideos(items) {
  return filterOutStudioDrafts(items).filter(
    (video) => !isFutureSchedule(readScheduledAt(video)),
  );
}

function FeedChevronNav({ activeIndex, videoCount, onStep, busy, className }) {
  const { t } = useTranslation();
  const chevronBtnClass =
    "flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center bg-transparent text-[20px] text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.55)] transition hover:scale-105 disabled:cursor-not-allowed disabled:opacity-35";
  return (
    <div
      className={
        className ??
        "vibely-feed-chrome-rail flex flex-col items-center gap-0.5"
      }
    >
      <button
        type="button"
        aria-label={t("feed.prevVideo")}
        className={chevronBtnClass}
        disabled={busy || activeIndex === 0}
        onClick={() => onStep(-1)}
      >
        <IoChevronUp aria-hidden />
      </button>
      <button
        type="button"
        aria-label={t("feed.nextVideo")}
        className={chevronBtnClass}
        disabled={busy || activeIndex >= videoCount - 1}
        onClick={() => onStep(1)}
      >
        <IoChevronDown aria-hidden />
      </button>
    </div>
  );
}

export function VerticalVideoFeed({ token, user, onLogout, authReady, feedMode = "latest", activeMenuId = "latest", sharedPublicId }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const isFollowingFeed = feedMode === "following";
  const isFriendsFeed = feedMode === "friends";
  const activeFeedTab = isFriendsFeed ? "friends" : isFollowingFeed ? "following" : "for-you";
  const connectionFeed = isFriendsFeed ? apiClient.getFriendsFeed : apiClient.getFollowingFeed;
  const isForYouFeed = feedMode === "for-you";
  const studioNavRef = useRef(null);
  const [videos, setVideos] = useState([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [nextCursor, setNextCursor] = useState(null);
  const [hasMoreFeed, setHasMoreFeed] = useState(false);
  const loadMoreLockRef = useRef(false);
  const virtualFeedRef = useRef(null);

  const [feedStepBusy, setFeedStepBusy] = useState(false);
  const feedStepBusyRef = useRef(false);
  const activeIndexRef = useRef(activeIndex);
  activeIndexRef.current = activeIndex;

  const moveFeedBySteps = useCallback(
    (steps) => {
      if (!steps || feedStepBusyRef.current) return;
      const max = Math.max(0, videos.length - 1);
      const target = Math.min(
        Math.max(0, activeIndexRef.current + steps),
        max,
      );
      if (target === activeIndexRef.current) return;

      feedStepBusyRef.current = true;
      setFeedStepBusy(true);

      const finish = () => {
        feedStepBusyRef.current = false;
        setFeedStepBusy(false);
      };

      if (virtualFeedRef.current?.smoothScrollToIndex) {
        virtualFeedRef.current.smoothScrollToIndex(target, {
          onComplete: finish,
        });
        return;
      }

      setActiveIndex(target);
      queueMicrotask(() => virtualFeedRef.current?.scrollToIndex(target));
      window.setTimeout(finish, 320);
    },
    [videos.length],
  );

  const { requestStep: requestFeedStep, reset: resetFeedStepPending } =
    useRapidStepNavigation({
      onStep: moveFeedBySteps,
      delayMs: 200,
      maxBurst: 4,
      cooldownMs: 280,
    });

  useEffect(() => {
    resetFeedStepPending();
  }, [activeIndex, resetFeedStepPending]);
  /** Chừa ít px trên/dưới — video gần full viewport như TikTok web. */
  const computeFeedSlotHeight = useCallback(() => {
    if (typeof window === "undefined") return 760;
    const mobile = isMobileFeedLayout();
    if (mobile) {
      const viewportH =
        window.visualViewport?.height ?? window.innerHeight;
      return Math.max(
        320,
        Math.round(
          viewportH -
            MOBILE_FEED_VIDEO_TOP_INSET_PX -
            MOBILE_FEED_BOTTOM_NAV_PX,
        ),
      );
    }
    const insetPx = 12;
    const viewportH = window.visualViewport?.height ?? window.innerHeight;
    return Math.max(320, Math.round(viewportH - insetPx * 2));
  }, []);
  const [feedSlotHeightPx, setFeedSlotHeightPx] = useState(() =>
    typeof window === "undefined" ? 760 : computeFeedSlotHeight(),
  );
  const [mobileLayout, setMobileLayout] = useState(() => isMobileFeedLayout());
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 1023px)");
    const sync = () => setMobileLayout(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);
  useEffect(() => {
    const syncHeight = () => setFeedSlotHeightPx(computeFeedSlotHeight());
    syncHeight();
    window.addEventListener("resize", syncHeight);
    window.visualViewport?.addEventListener("resize", syncHeight);
    window.visualViewport?.addEventListener("scroll", syncHeight);
    return () => {
      window.removeEventListener("resize", syncHeight);
      window.visualViewport?.removeEventListener("resize", syncHeight);
      window.visualViewport?.removeEventListener("scroll", syncHeight);
    };
  }, [computeFeedSlotHeight]);
  const mobileFeedSlotRef = useRef(null);
  const [measuredMobileSlotPx, setMeasuredMobileSlotPx] = useState(
    feedSlotHeightPx,
  );
  useLayoutEffect(() => {
    if (!mobileLayout) return undefined;
    const el = mobileFeedSlotRef.current;
    if (!el) return undefined;
    const sync = () => {
      const next = el.clientHeight;
      if (next > 0) setMeasuredMobileSlotPx(next);
    };
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    window.addEventListener("resize", sync);
    window.visualViewport?.addEventListener("resize", sync);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", sync);
      window.visualViewport?.removeEventListener("resize", sync);
    };
  }, [mobileLayout, feedSlotHeightPx, videos.length]);
  const [activeMenu, setActiveMenu] = useState(activeMenuId);

  useEffect(() => {
    setActiveMenu(activeMenuId);
  }, [activeMenuId]);

  const [liked, setLiked] = useState(false);
  const [bookmarked, setBookmarked] = useState(false);
  const [reposted, setReposted] = useState(false);
  const [repostBusy, setRepostBusy] = useState(false);
  const [repostToastOpen, setRepostToastOpen] = useState(false);
  const repostToastTimerRef = useRef(null);
  const [notInterestedToastOpen, setNotInterestedToastOpen] = useState(false);
  const notInterestedToastTimerRef = useRef(null);
  const [shareModalOpen, setShareModalOpen] = useState(false);
  const [shareVideo, setShareVideo] = useState(null);
  const [bookmarkToastOpen, setBookmarkToastOpen] = useState(false);
  const [bookmarkManageOpen, setBookmarkManageOpen] = useState(false);
  const [newCollectionOpen, setNewCollectionOpen] = useState(false);
  const bookmarkButtonRef = useRef(null);
  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);
  const feedVideoRef = useRef(null);
  /** Document PiP window (TikTok-style floating player); null when closed. */
  const [docPipWindow, setDocPipWindow] = useState(null);
  const docPipWindowRef = useRef(null);
  /** 0–1; khi bật tiếng dùng max. */
  const [feedVolume, setFeedVolume] = useState(1);
  /** Tắt tiếng mặc định để autoplay ổn định (TikTok-style). */
  const [feedSoundOn, setFeedSoundOn] = useState(false);
  const feedMuted = !feedSoundOn || feedVolume === 0;
  /** Trình duyệt chỉ cho autoplay có tiếng sau gesture — tạm mute đến khi user chạm/click. */
  const [soundUnlocked, setSoundUnlocked] = useState(false);
  const playbackMuted = feedMuted || (feedSoundOn && !soundUnlocked);
  const [feedMoreMenuOpen, setFeedMoreMenuOpen] = useState(false);
  /** HLS: 'auto' | '540' | '720' (hls.js); Safari native HLS không đổi rendition qua UI này */
  const [feedVideoQuality] = usePersistedFeedVideoQuality();
  const [feedPlaybackSpeed, setFeedPlaybackSpeed] = usePersistedFeedPlaybackSpeed();
  const [feedAutoScrollEnabled, setFeedAutoScrollEnabled] =
    usePersistedFeedAutoScroll();
  const [, setFeedPaused] = useState(true);
  const [userPaused, setUserPaused] = useState(false);
  const [feedCommentsOpen, setFeedCommentsOpen] = useState(false);
  const [mobileCommentsLayout, setMobileCommentsLayout] = useState(() =>
    computeMobileFeedCommentsLayout({ includeBottomNav: true, includeTopBar: true }),
  );
  useEffect(() => {
    if (!mobileLayout) return undefined;
    const sync = () => {
      setMobileCommentsLayout(
        computeMobileFeedCommentsLayout({ includeBottomNav: true, includeTopBar: true }),
      );
    };
    sync();
    window.addEventListener("resize", sync);
    window.visualViewport?.addEventListener("resize", sync);
    window.visualViewport?.addEventListener("scroll", sync);
    return () => {
      window.removeEventListener("resize", sync);
      window.visualViewport?.removeEventListener("resize", sync);
      window.visualViewport?.removeEventListener("scroll", sync);
    };
  }, [mobileLayout, feedCommentsOpen]);
  const activeFeedSlotHeightPx =
    mobileLayout && videos.length > 0
      ? measuredMobileSlotPx
      : feedSlotHeightPx;
  const [commentDraft, setCommentDraft] = useState("");
  const [feedComments, setFeedComments] = useState([]);
  const [feedCommentsLoading, setFeedCommentsLoading] = useState(false);
  const [feedCommentsError, setFeedCommentsError] = useState("");
  const [commentPostError, setCommentPostError] = useState("");
  const [followBusyAuthorId, setFollowBusyAuthorId] = useState(null);
  const [followSuccessPublicId, setFollowSuccessPublicId] = useState(null);
  const [followedAuthorIds, setFollowedAuthorIds] = useState(() =>
    readFeedFollowedAuthorIds(token),
  );
  const feedViewQualifySentRef = useRef(new Set());
  const feedViewPlaythroughSentRef = useRef(new Set());
  const followBadgeTimerRef = useRef(null);

  useEffect(() => {
    const unlock = () => setSoundUnlocked(true);
    window.addEventListener("pointerdown", unlock, { once: true, capture: true });
    return () =>
      window.removeEventListener("pointerdown", unlock, { capture: true });
  }, []);

  useEffect(() => {
    setFollowedAuthorIds(readFeedFollowedAuthorIds(token));
  }, [token]);

  useEffect(() => {
    if (followedAuthorIds.size === 0) return;
    setVideos((prev) => {
      let changed = false;
      const next = prev.map((video) => {
        const authorId = Number(video?.authorId);
        if (
          Number.isFinite(authorId) &&
          followedAuthorIds.has(authorId) &&
          !video?.isAuthorFollowed
        ) {
          changed = true;
          return { ...video, isAuthorFollowed: true };
        }
        return video;
      });
      return changed ? next : prev;
    });
  }, [followedAuthorIds, videos]);

  useEffect(
    () => () => {
      if (followBadgeTimerRef.current != null) {
        clearTimeout(followBadgeTimerRef.current);
      }
    },
    [],
  );
  /** false cho đến khi lần fetch feed (theo token/menu/location) chạy xong — tránh flash “feed trống” khi reload. */
  const [feedHydrated, setFeedHydrated] = useState(false);
  const [feedFailed, setFeedFailed] = useState(false);
  const [shareUnavailable, setShareUnavailable] = useState(false);
  const [feedRetry, setFeedRetry] = useState(0);

  const activeVideo = videos[activeIndex] ?? null;
  const [stageWide, setStageWide] = useState(false);
  const feedDockLandscape = feedCommentsOpen && stageWide;

  useEffect(() => {
    recordProfileLastWatchedFromVideo(activeVideo, { tab: "videos" });
  }, [activeVideo?.publicId, activeVideo?.authorUsername]);

  useEffect(() => {
    const id =
      activeVideo?.publicId != null && isVideoPublicId(activeVideo.publicId)
        ? String(activeVideo.publicId)
        : null;
    return () => {
      if (id != null) {
        feedViewQualifySentRef.current.delete(id);
        feedViewPlaythroughSentRef.current.delete(id);
      }
    };
  }, [activeVideo?.publicId]);

  const patchVideoByPublicId = useCallback((publicId, patch) => {
    const key = normalizeVideoPublicId(publicId);
    if (!key) return;
    setVideos((prev) =>
      prev.map((v) =>
        videoPublicIdOf(v) === key ? { ...v, ...patch } : v,
      ),
    );
  }, []);

  const mediaflowVideo = Boolean(activeVideo?.mediaflowPlayback);
  const recordMediaFlowView = useMediaFlowPlaybackView(mediaflowVideo && activeVideo.mediaKind !== 'PHOTO' ? activeVideo.publicId : null, token,
    mediaFlowPlaybackSource(location, feedMode, activeVideo?.publicId));
  const interactions = useFeedInteractions(mediaflowVideo ? activeVideo.publicId : null, token, patchVideoByPublicId);
  const { toggle: toggleInteraction } = interactions;
  const videoLiked = mediaflowVideo ? Boolean(interactions.state?.liked) : liked;
  const videoBookmarked = mediaflowVideo ? Boolean(interactions.state?.bookmarked) : bookmarked;
  const interactionDisabled = mediaflowVideo && Boolean(token) && (!interactions.state || interactions.pending || Boolean(interactions.error));
  const watchPath = buildVideoWatchPath(activeVideo?.publicId) || location.pathname;
  const interactionLogin = `/login?${new URLSearchParams({ redirect_url: watchPath })}`;
  const commentLogin = `/login?${new URLSearchParams({ redirect_url: `${watchPath}?comments=1` })}`;

  /** Feed có thể cache video trước khi HLS xong — đồng bộ masterPlaylistUrl để bật 540p/720p. */
  useEffect(() => {
    const publicId = activeVideo?.publicId;
    if (!publicId || !isVideoPublicId(publicId)) return undefined;
    if (isHlsPlaybackUrl(resolveFeedPlaybackUrl(activeVideo))) return undefined;

    let cancelled = false;
    let attempts = 0;

    const syncPlaybackArtifacts = async () => {
      if (cancelled || attempts >= 12) return;
      attempts += 1;
      try {
        const fresh = await apiClient.getVideo(publicId, { token });
        if (cancelled || !fresh?.masterPlaylistUrl?.trim()) return;
        patchVideoByPublicId(publicId, {
          masterPlaylistUrl: fresh.masterPlaylistUrl,
          sourceHeightPx: fresh.sourceHeightPx,
          sourceWidthPx: fresh.sourceWidthPx,
          durationSeconds: fresh.durationSeconds,
          status: fresh.status,
          aiEnhanced: Boolean(fresh.aiEnhanced),
          aiEnhancedLabel: fresh.aiEnhancedLabel ?? null,
          standardMasterPlaylistUrl: fresh.standardMasterPlaylistUrl ?? null,
        });
      } catch {
        /* noop */
      }
    };

    void syncPlaybackArtifacts();
    const timer = window.setInterval(() => {
      void syncPlaybackArtifacts();
    }, 5000);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [
    activeVideo?.publicId,
    activeVideo?.masterPlaylistUrl,
    patchVideoByPublicId,
    token,
  ]);

  const patchVideosByAuthorId = useCallback((authorId, patch) => {
    const key = Number(authorId);
    if (!Number.isFinite(key)) return;
    setVideos((prev) =>
      prev.map((video) =>
        Number(video?.authorId) === key ? { ...video, ...patch } : video,
      ),
    );
  }, []);

  const markAuthorFollowedInSession = useCallback(
    (authorId) => {
      const key = Number(authorId);
      if (!Number.isFinite(key) || key <= 0) return;
      setFollowedAuthorIds((prev) => {
        const next = new Set(prev);
        next.add(key);
        writeFeedFollowedAuthorIds(token, next);
        return next;
      });
    },
    [token],
  );

  const hydrateFeedFollowState = useCallback(
    (items) =>
      filterOutStudioDrafts(items).map((item) => {
        const normalized = normalizeVideoItem(item);
        const authorId = Number(normalized?.authorId);
        if (Number.isFinite(authorId) && followedAuthorIds.has(authorId)) {
          return { ...normalized, isAuthorFollowed: true };
        }
        return normalized;
      }),
    [followedAuthorIds],
  );

  const startFollowSuccessFlash = useCallback((publicId) => {
    const key = normalizeVideoPublicId(publicId);
    if (!key) return;
    if (followBadgeTimerRef.current != null) {
      clearTimeout(followBadgeTimerRef.current);
    }
    setFollowSuccessPublicId(key);
    followBadgeTimerRef.current = setTimeout(() => {
      setFollowSuccessPublicId((current) => (current === key ? null : current));
      followBadgeTimerRef.current = null;
    }, 500);
  }, []);

  const clearFollowSuccessFlash = useCallback((publicId) => {
    const key = normalizeVideoPublicId(publicId);
    if (!key) return;
    if (followBadgeTimerRef.current != null) {
      clearTimeout(followBadgeTimerRef.current);
      followBadgeTimerRef.current = null;
    }
    setFollowSuccessPublicId((current) => (current === key ? null : current));
  }, []);

  const showActiveAuthorFollowBadge = useMemo(() => {
    if (!activeVideo) return false;
    const authorId = Number(activeVideo.authorId);
    if (!Number.isFinite(authorId) || authorId <= 0) return false;
    if (Number(user?.id) === authorId) return false;
    return !activeVideo.isAuthorFollowed;
  }, [activeVideo, user?.id]);

  const showActiveAuthorFollowSuccess = useMemo(() => {
    return (
      normalizeVideoPublicId(activeVideo?.publicId) != null &&
      normalizeVideoPublicId(activeVideo?.publicId) === followSuccessPublicId
    );
  }, [activeVideo?.publicId, followSuccessPublicId]);

  const handleActiveAuthorFollow = useCallback(
    async (event) => {
      event.preventDefault();
      event.stopPropagation();
      const authorId = Number(activeVideo?.authorId);
      const publicId = normalizeVideoPublicId(activeVideo?.publicId);
      if (!Number.isFinite(authorId) || authorId <= 0) return;
      if (!publicId) return;
      if (Number(user?.id) === authorId) return;
      if (!token) {
        navigate("/login");
        return;
      }
      if (followBusyAuthorId === authorId) return;

      setFollowBusyAuthorId(authorId);
      markAuthorFollowedInSession(authorId);
      patchVideosByAuthorId(authorId, { isAuthorFollowed: true });
      startFollowSuccessFlash(publicId);
      try {
        await apiClient.follow(authorId, token);
      } catch {
        clearFollowSuccessFlash(publicId);
        patchVideosByAuthorId(authorId, { isAuthorFollowed: false });
      } finally {
        setFollowBusyAuthorId(null);
      }
    },
    [
      activeVideo?.authorId,
      activeVideo?.publicId,
      clearFollowSuccessFlash,
      followBusyAuthorId,
      markAuthorFollowedInSession,
      navigate,
      patchVideosByAuthorId,
      startFollowSuccessFlash,
      token,
      user?.id,
    ],
  );

  const openBookmarkManagePopover = useCallback(() => {
    setBookmarkToastOpen(false);
    setBookmarkManageOpen(true);
  }, []);

  const openNewCollectionModal = useCallback(() => {
    setBookmarkManageOpen(false);
    setNewCollectionOpen(true);
  }, []);

  const handleBookmarkToggle = useCallback(() => {
    if (mediaflowVideo) {
      if (!token) navigate(interactionLogin);
      else void toggleInteraction('bookmarks');
      return;
    }
    if (!token) {
      navigate("/login");
      return;
    }
    if (!isVideoPublicId(activeVideo?.publicId)) return;
    const next = !bookmarked;
    const prevBm = Number(activeVideo.bookmarkCount ?? 0);
    setBookmarked(next);
    patchVideoByPublicId(activeVideo.publicId, {
      bookmarkCount: Math.max(0, prevBm + (next ? 1 : -1)),
    });
    if (next) {
      setBookmarkToastOpen(true);
    } else {
      setBookmarkToastOpen(false);
      setBookmarkManageOpen(false);
    }
    const req = next
      ? apiClient.bookmarkVideo(activeVideo.publicId, token)
      : apiClient.unbookmarkVideo(activeVideo.publicId, token);
    req.catch(() => {
      setBookmarked(!next);
      patchVideoByPublicId(activeVideo.publicId, { bookmarkCount: prevBm });
      if (next) setBookmarkToastOpen(false);
    });
  }, [token, activeVideo, bookmarked, patchVideoByPublicId, mediaflowVideo, interactionLogin, toggleInteraction]);

  const handleRepostToggle = useCallback(() => {
    if (!isVideoPublicId(activeVideo?.publicId)) return;
    if (!token) {
      navigate("/login");
      return;
    }
    if (repostBusy) return;
    const next = !reposted;
    setRepostBusy(true);
    setReposted(next);
    if (next) {
      setRepostToastOpen(true);
      if (repostToastTimerRef.current) {
        window.clearTimeout(repostToastTimerRef.current);
      }
      repostToastTimerRef.current = window.setTimeout(() => {
        setRepostToastOpen(false);
      }, 2500);
    } else {
      setRepostToastOpen(false);
    }
    const req = next
      ? apiClient.repostVideo(activeVideo.publicId, token)
      : apiClient.unrepostVideo(activeVideo.publicId, token);
    req
      .catch(() => {
        setReposted(!next);
        if (next) setRepostToastOpen(false);
      })
      .finally(() => {
        setRepostBusy(false);
      });
  }, [token, activeVideo, repostBusy, reposted, navigate]);

  const showNotInterestedToast = useCallback(() => {
    setNotInterestedToastOpen(true);
    if (notInterestedToastTimerRef.current) {
      window.clearTimeout(notInterestedToastTimerRef.current);
    }
    notInterestedToastTimerRef.current = window.setTimeout(() => {
      setNotInterestedToastOpen(false);
    }, 2800);
  }, []);

  useEffect(
    () => () => {
      if (repostToastTimerRef.current) {
        window.clearTimeout(repostToastTimerRef.current);
      }
      if (notInterestedToastTimerRef.current) {
        window.clearTimeout(notInterestedToastTimerRef.current);
      }
    },
    [],
  );

  const loadMoreFeed = useCallback(async () => {
    if (!hasMoreFeed || loadMoreLockRef.current) return;
    if (!nextCursor) return;
    loadMoreLockRef.current = true;
    try {
      const response = isFollowingFeed || isFriendsFeed
        ? await connectionFeed(token, { size: FEED_CONFIG.PAGE_SIZE, cursor: nextCursor })
        : isForYouFeed
        ? await apiClient.getForYouFeed({
            size: FEED_CONFIG.PAGE_SIZE,
            cursor: nextCursor,
            token,
          })
        : await apiClient.getFeed({
            size: FEED_CONFIG.PAGE_SIZE,
            sort: "latest",
            cursor: nextCursor,
            token,
          });
      const items = response?.items ?? [];
      const chunk = isForYouFeed
        ? filterNotInterestedVideos(hydrateFeedFollowState(items))
        : hydrateFeedFollowState(items);
      setVideos((prev) => {
        const merged = mergeVideosByPublicId(prev, chunk);
        const trimmed = trimFeedItemsIfNeeded(merged, activeIndex);
        if (trimmed.activeIndex !== activeIndex) {
          queueMicrotask(() => setActiveIndex(trimmed.activeIndex));
        }
        return trimmed.items;
      });
      setHasMoreFeed(Boolean(response?.hasNext));
      setNextCursor(response?.nextCursor ?? null);
    } catch {
      /* ignore */
    } finally {
      loadMoreLockRef.current = false;
    }
  }, [
    isFollowingFeed,
    isFriendsFeed,
    connectionFeed,
    isForYouFeed,
    hasMoreFeed,
    nextCursor,
    activeIndex,
    token,
    hydrateFeedFollowState,
  ]);

  const handleNotInterested = useCallback(() => {
    const idx = activeIndexRef.current;
    const video = videos[idx];
    const publicId = videoPublicIdOf(video);
    if (!publicId) return;

    markVideoNotInterested(publicId);
    setFeedMoreMenuOpen(false);
    showNotInterestedToast();

    setVideos((prev) => {
      const next = prev.filter((item) => videoPublicIdOf(item) !== publicId);
      const newIdx =
        next.length === 0 ? 0 : Math.min(idx, Math.max(0, next.length - 1));
      queueMicrotask(() => {
        setActiveIndex(newIdx);
        virtualFeedRef.current?.scrollToIndex?.(newIdx);
        if (next.length <= 2) {
          void loadMoreFeed();
        }
      });
      return next;
    });
  }, [videos, showNotInterestedToast, loadMoreFeed]);

  useEffect(() => {
    const raw =
      location.state?.focusVideoPublicId ?? location.state?.focusVideoId;
    const openComments = location.state?.openComments;
    const showToast = Boolean(location.state?.feedNotInterestedToast);
    if (raw == null && openComments == null && !showToast) return;
    if (showToast) showNotInterestedToast();
    if (raw != null || openComments != null) {
      studioNavRef.current = {
        publicId: normalizeVideoPublicId(raw),
        openComments: Boolean(openComments),
      };
    }
    navigate(location.pathname, { replace: true, state: null });
  }, [location.state, location.pathname, navigate, showNotInterestedToast]);

  useEffect(() => {
    if (!authReady) return undefined;

    let isMounted = true;
    const sharedRequest = new AbortController();
    setFeedHydrated(false);
    setFeedFailed(false);
    setShareUnavailable(false);
    setVideos([]);
    setActiveIndex(0);
    setFeedCommentsOpen(false);
    setFeedMoreMenuOpen(false);
    setNextCursor(null);
    setHasMoreFeed(false);
    const params = new URLSearchParams(location.search);
    const rawV = params.get("v");
    let queryFocusId = null;
    let queryOpenComments = false;
    if (sharedPublicId == null && rawV != null) {
      queryFocusId = normalizeVideoPublicId(rawV);
      if (queryFocusId) {
        queryOpenComments = params.get("comments") === "1";
      }
      const path = location.pathname;
      queueMicrotask(() =>
        navigate({ pathname: path, search: "" }, { replace: true }),
      );
    }

    const pending = studioNavRef.current;
    if (pending != null) {
      studioNavRef.current = null;
    }
    const focusId = pending?.publicId ?? queryFocusId;
    const openComments =
      Boolean(pending?.openComments) || queryOpenComments;

    (async () => {
      try {
        if (sharedPublicId != null) {
          const startAt = normalizeVideoPublicId(sharedPublicId);
          if (!startAt) {
            setShareUnavailable(true);
            return;
          }
          try {
            const response = await apiClient.getFeed({ size: FEED_CONFIG.PAGE_SIZE, startAt, token, signal: sharedRequest.signal });
            if (!isMounted) return;
            setVideos(hydrateFeedFollowState(response.items));
            setNextCursor(response.nextCursor);
            setHasMoreFeed(response.hasNext);
            if (params.get('comments') === '1') setFeedCommentsOpen(true);
          } catch (failure) {
            if (!isMounted) return;
            if (failure.status === 404) setShareUnavailable(true);
            else setFeedFailed(true);
          }
          return;
        }
        if (isFollowingFeed || isFriendsFeed) {
          if (!token) {
            if (!isMounted) return;
            setVideos([]);
            setActiveIndex(0);
            setNextCursor(null);
            setHasMoreFeed(false);
            return;
          }
          const response = await connectionFeed(token, {
            size: FEED_CONFIG.PAGE_SIZE,
            signal: sharedRequest.signal,
          });
          const items = response?.items ?? [];
          if (!isMounted) return;
          setVideos(hydrateFeedFollowState(items));
          setActiveIndex(0);
          setNextCursor(response?.nextCursor ?? null);
          setHasMoreFeed(Boolean(response?.hasNext));
          return;
        }

        const request = isForYouFeed
          ? apiClient.getForYouFeed({
              size: FEED_CONFIG.PAGE_SIZE,
              token,
            })
          : apiClient.getFeed({
              size: FEED_CONFIG.PAGE_SIZE,
              sort: "latest",
              token,
            });

        try {
          const response = await request;
          const items = response?.items ?? [];
          if (!isMounted) return;

          let normalized = hydrateFeedFollowState(items);
          if (isForYouFeed) {
            normalized = filterNotInterestedVideos(normalized);
          }

          if (items.length === 0) {
            if (focusId != null) {
              try {
                const one = await apiClient.getVideo(focusId, { token });
                const focusNorm = hydrateFeedFollowState([one])[0];
                normalized = [focusNorm];
                const idx = 0;
                setActiveIndex(idx);
                if (openComments) setFeedCommentsOpen(true);
                queueMicrotask(() => virtualFeedRef.current?.scrollToIndex(idx));
                setVideos(normalized);
                setNextCursor(null);
                setHasMoreFeed(false);
                return;
              } catch {
                /* fall through */
              }
            }
            if (token) {
              try {
                const mine = await apiClient.getMyUploadedVideos(token, {
                  page: 0,
                  size: 16,
                });
                const mineItems = filterOutUnpublishedOwnVideos(mine?.items);
                if (mineItems.length > 0) {
                  normalized = hydrateFeedFollowState(mineItems);
                  if (isForYouFeed) {
                    normalized = filterNotInterestedVideos(normalized);
                  }
                  setActiveIndex(0);
                  setVideos(normalized);
                  setNextCursor(null);
                  setHasMoreFeed(Boolean(mine?.hasNext));
                  return;
                }
              } catch {
                /* fall through */
              }
              setActiveIndex(0);
              setVideos([]);
              setNextCursor(null);
              setHasMoreFeed(false);
              return;
            }
            setVideos([]);
            setNextCursor(null);
            setHasMoreFeed(false);
            return;
          }

          if (focusId != null) {
            const has = normalized.some(
              (v) => videoPublicIdOf(v) === focusId,
            );
            if (!has) {
              try {
                const one = await apiClient.getVideo(focusId, { token });
                const focusNorm = hydrateFeedFollowState([one])[0];
                normalized = [focusNorm, ...normalized];
              } catch {
                /* không tải được video (đã gỡ / lỗi mạng) */
              }
            }
            const idx = normalized.findIndex(
              (v) => videoPublicIdOf(v) === focusId,
            );
            if (idx >= 0) {
              setActiveIndex(idx);
              if (openComments) setFeedCommentsOpen(true);
              queueMicrotask(() => virtualFeedRef.current?.scrollToIndex(idx));
            }
          }

          setVideos(normalized);
          setHasMoreFeed(Boolean(response?.hasNext));
          setNextCursor(response?.nextCursor ?? null);
        } catch {
          if (isMounted) {
            setFeedFailed(true);
            if (token) {
              try {
                const mine = await apiClient.getMyUploadedVideos(token, {
                  page: 0,
                  size: 16,
                });
                const mineItems = filterOutUnpublishedOwnVideos(mine?.items);
                if (mineItems.length > 0) {
                  let fallback = hydrateFeedFollowState(mineItems);
                  if (isForYouFeed) {
                    fallback = filterNotInterestedVideos(fallback);
                  }
                  setVideos(fallback);
                  setHasMoreFeed(Boolean(mine?.hasNext));
                  setNextCursor(null);
                  return;
                }
              } catch {
                /* noop */
              }
              setVideos([]);
            } else {
              setVideos([]);
            }
            setNextCursor(null);
            setHasMoreFeed(false);
          }
        }
      } finally {
        if (isMounted) setFeedHydrated(true);
      }
    })();

    return () => {
      isMounted = false;
      sharedRequest.abort();
    };
  }, [authReady, token, location.pathname, location.key, navigate, hydrateFeedFollowState, feedMode, isFollowingFeed, isFriendsFeed, connectionFeed, isForYouFeed, feedRetry, sharedPublicId]);

  /** Khi video mới READY sau upload, feed ban đầu có thể chỉ 1 item — poll nhẹ để bổ sung. */
  useEffect(() => {
    if (!authReady || isFollowingFeed || !isForYouFeed) return undefined;
    if (videos.length >= FEED_CONFIG.PAGE_SIZE) return undefined;

    let cancelled = false;

    const syncFeed = async () => {
      try {
        const response = await apiClient.getForYouFeed({
          size: FEED_CONFIG.PAGE_SIZE,
          token,
        });
        const items = filterNotInterestedVideos(
          hydrateFeedFollowState(response?.items ?? []),
        );
        if (cancelled || items.length === 0) return;
        setVideos((prev) => {
          const merged = mergeVideosByPublicId(prev, items);
          return merged.length > prev.length ? merged : prev;
        });
        setHasMoreFeed(Boolean(response?.hasNext));
        setNextCursor(response?.nextCursor ?? null);
      } catch {
        /* noop */
      }
    };

    void syncFeed();
    const timer = window.setInterval(() => {
      void syncFeed();
    }, 12000);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [
    authReady,
    hydrateFeedFollowState,
    isFollowingFeed,
    isForYouFeed,
    token,
    videos.length,
  ]);

  useEffect(() => {
    setActiveIndex((idx) => {
      if (videos.length === 0) return 0;
      return Math.min(Math.max(0, idx), videos.length - 1);
    });
  }, [videos]);

  useEffect(() => {
    if (videos.length === 0) {
      setFeedCommentsOpen(false);
      setFeedMoreMenuOpen(false);
    }
  }, [videos.length]);

  useEffect(() => {
    setLiked(false);
    setBookmarked(false);
    setShareModalOpen(false);
    setBookmarkToastOpen(false);
    setBookmarkManageOpen(false);
    setFeedMoreMenuOpen(false);
  }, [activeIndex]);

  const handleVideoContextShare = useCallback(
    (video) => {
      const targetId = videoPublicIdOf(video);
      if (!targetId) return;
      if (video.mediaflowPlayback) {
        setShareVideo(video);
        return;
      }
      const idx = videos.findIndex((item) => videoPublicIdOf(item) === targetId);
      if (idx >= 0 && idx !== activeIndexRef.current) {
        setActiveIndex(idx);
      }
      setShareModalOpen(true);
    },
    [videos],
  );

  const handleVideoContextCopyLink = useCallback(async (video) => {
    if (video?.mediaflowPlayback) {
      try {
        await navigator.clipboard.writeText(buildVideoWatchUrl(video.publicId));
      } catch {
        setShareVideo(video);
      }
      return;
    }
    const url = buildShareableVideoUrl(video?.publicId, video?.authorUsername, {
      shareMethod: 'copy_link',
    });
    if (!url) return;
    await navigator.clipboard.writeText(url);
  }, []);

  useEffect(() => {
    if (!authReady || !token || mediaflowVideo || !isVideoPublicId(activeVideo?.publicId)) {
      return;
    }
    let cancelled = false;
    apiClient
      .getVideoMeState(activeVideo.publicId, token)
      .then((s) => {
        if (!cancelled) {
          setLiked(Boolean(s?.liked));
          setBookmarked(Boolean(s?.bookmarked));
          setReposted(Boolean(s?.reposted));
        }
      })
      .catch(() => {
        if (!cancelled) {
          setLiked(false);
          setBookmarked(false);
          setReposted(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [authReady, token, activeVideo?.publicId, mediaflowVideo]);

  useEffect(() => {
    setCommentDraft("");
    setFeedComments([]);
    setFeedCommentsError("");
    setCommentPostError("");
  }, [activeIndex]);

  useEffect(() => {
    if (!feedCommentsOpen || mediaflowVideo || !isVideoPublicId(activeVideo?.publicId)) {
      return undefined;
    }
    let cancelled = false;
    const vid = activeVideo.publicId;
    setFeedCommentsLoading(true);
    setFeedCommentsError("");
    apiClient
      .getComments(vid, { token })
      .then((list) => {
        if (!cancelled) {
          setFeedComments(
            (Array.isArray(list) ? list : []).map((row) => ({
              ...row,
              likeCount: Number(row?.likeCount ?? 0),
              likedByViewer: Boolean(row?.likedByViewer),
            })),
          );
        }
      })
      .catch((e) => {
        if (!cancelled) {
          setFeedCommentsError(
            e instanceof Error ? e.message : t('feed.loadCommentsFailed'),
          );
          setFeedComments([]);
        }
      })
      .finally(() => {
        if (!cancelled) setFeedCommentsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [feedCommentsOpen, activeVideo?.publicId, token, mediaflowVideo]);

  useEffect(() => {
    if (!feedCommentsOpen) return undefined;
    const onKey = (e) => {
      if (e.key === "Escape") setFeedCommentsOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [feedCommentsOpen]);

  useEffect(() => {
    if (!feedMoreMenuOpen) return undefined;
    const onKey = (e) => {
      if (e.key === "Escape") setFeedMoreMenuOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [feedMoreMenuOpen]);

  useEffect(() => {
    const onKeyDown = (e) => {
      if (
        shareModalOpen ||
        feedMoreMenuOpen ||
        showLogoutConfirm ||
        mobileMenuOpen
      ) {
        return
      }
      if (!shouldHandleGlobalShortcut(e)) return
      if (isSpaceKey(e)) {
        e.preventDefault()
        requestFeedStep(1)
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [
    feedMoreMenuOpen,
    mobileMenuOpen,
    requestFeedStep,
    shareModalOpen,
    showLogoutConfirm,
  ])

  const onActiveFeedPlaybackTick = useCallback((e) => {
    if (mediaflowVideo) {
      recordMediaFlowView(e);
      return;
    }
    const el = e.currentTarget;
    if (!el || el.tagName !== "VIDEO") return;
    const idAttr = el.getAttribute("data-feed-video-id");
    if (idAttr == null || !String(idAttr).trim()) return;

    const dur = getVideoDurationSeconds(el);
    const id = String(idAttr);
    if (!isVideoPublicId(id)) return;

    const watchedMs = Math.floor(el.currentTime * 1000);
    const durationMs = dur > 0 ? Math.floor(dur * 1000) : null;

    if (
      durationMs != null &&
      !feedViewPlaythroughSentRef.current.has(id) &&
      watchTimeNearPlaythroughEnd(watchedMs, durationMs)
    ) {
      feedViewPlaythroughSentRef.current.add(id);
      apiClient
        .recordVideoView(
          id,
          withViewTrafficFields(
            {
              watchedMs,
              durationMs,
            },
            resolveViewTrafficAttribution({
              pathname: location.pathname,
              search: location.search,
              state: location.state,
              feedMode,
              videoPublicId: id,
            }),
          ),
          { token },
        )
        .catch(() => {
          feedViewPlaythroughSentRef.current.delete(id);
        });
      return;
    }

    if (feedViewQualifySentRef.current.has(id)) return;
    if (!watchTimeQualifiesForViewRecord(watchedMs, durationMs)) return;
    feedViewQualifySentRef.current.add(id);
    apiClient
      .recordVideoView(
        id,
        withViewTrafficFields(
          {
            watchedMs,
            ...(durationMs != null ? { durationMs } : {}),
          },
          resolveViewTrafficAttribution({
            pathname: location.pathname,
            search: location.search,
            state: location.state,
            feedMode,
            videoPublicId: id,
          }),
        ),
        { token },
      )
      .catch(() => {
        feedViewQualifySentRef.current.delete(id);
      });
  }, [feedMode, location.pathname, location.search, location.state, mediaflowVideo, recordMediaFlowView, token]);

  const autoAdvanceAfterLoadRef = useRef(false);

  const onActiveFeedPlaybackEnded = useCallback(() => {
    if (!feedAutoScrollEnabled || userPaused || feedCommentsOpen) return;
    if (activeIndex < videos.length - 1) {
      moveFeedBySteps(1);
      return;
    }
    if (!hasMoreFeed) return;
    autoAdvanceAfterLoadRef.current = true;
    void loadMoreFeed();
  }, [
    feedAutoScrollEnabled,
    userPaused,
    feedCommentsOpen,
    activeIndex,
    videos.length,
    hasMoreFeed,
    loadMoreFeed,
    moveFeedBySteps,
  ]);

  useEffect(() => {
    if (!autoAdvanceAfterLoadRef.current) return;
    if (!feedAutoScrollEnabled || userPaused || feedCommentsOpen) {
      autoAdvanceAfterLoadRef.current = false;
      return;
    }
    if (activeIndex < videos.length - 1) {
      autoAdvanceAfterLoadRef.current = false;
      moveFeedBySteps(1);
    }
  }, [
    videos.length,
    activeIndex,
    feedAutoScrollEnabled,
    userPaused,
    feedCommentsOpen,
    moveFeedBySteps,
  ]);

  useEffect(() => {
    const el = feedVideoRef.current;
    if (!el) return;
    const v = Math.min(1, Math.max(0, feedVolume));
    el.volume = v;
    el.muted = playbackMuted;
  }, [feedVolume, playbackMuted, activeIndex, activeVideo?.publicId]);

  useEffect(() => {
    const el = feedVideoRef.current;
    if (!el) return;
    const rate = Number(feedPlaybackSpeed);
    el.playbackRate = Number.isFinite(rate) && rate > 0 ? rate : 1;
  }, [feedPlaybackSpeed, activeIndex, activeVideo?.publicId]);

  useEffect(() => {
    if (!soundUnlocked) return undefined;
    const el = feedVideoRef.current;
    if (!el) return undefined;
    el.muted = playbackMuted;
    el.volume = Math.min(1, Math.max(0, feedVolume));
    if (!userPaused) {
      void el.play().catch(() => {});
    }
    return undefined;
  }, [soundUnlocked, playbackMuted, feedVolume, activeVideo?.publicId, userPaused]);

  /** Mobile: ép play sau khi metadata sẵn sàng — tránh video đứng hình khi thanh tiến trình vẫn chạy. */
  useEffect(() => {
    if (!mobileLayout || userPaused) return undefined;
    let cancelled = false;
    const cleanups = [];

    const bind = () => {
      if (cancelled) return;
      const el = feedVideoRef.current;
      if (!el) return;
      el.muted = playbackMuted;
      const attemptPlay = () => {
        const current = feedVideoRef.current;
        if (!current || userPaused) return;
        void current.play().catch(() => {});
      };
      attemptPlay();
      el.addEventListener("canplay", attemptPlay);
      el.addEventListener("loadeddata", attemptPlay);
      cleanups.push(() => {
        el.removeEventListener("canplay", attemptPlay);
        el.removeEventListener("loadeddata", attemptPlay);
      });
    };

    bind();
    const t1 = window.setTimeout(bind, 80);
    const t2 = window.setTimeout(bind, 280);

    return () => {
      cancelled = true;
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      cleanups.forEach((fn) => fn());
    };
  }, [
    mobileLayout,
    activeIndex,
    activeVideo?.publicId,
    userPaused,
    playbackMuted,
  ]);

  useEffect(() => {
    setUserPaused(false);
  }, [activeIndex, activeVideo?.publicId]);

  useEffect(() => {
    const el = feedVideoRef.current;
    if (!el || !activeVideo?.videoUrl) return undefined;
    const onPlay = () => setFeedPaused(false);
    const onPause = () => setFeedPaused(true);
    const sync = () => setFeedPaused(el.paused);
    el.addEventListener("play", onPlay);
    el.addEventListener("pause", onPause);
    el.addEventListener("playing", onPlay);
    el.addEventListener("loadeddata", sync);
    sync();
    return () => {
      el.removeEventListener("play", onPlay);
      el.removeEventListener("pause", onPause);
      el.removeEventListener("playing", onPlay);
      el.removeEventListener("loadeddata", sync);
    };
  }, [activeIndex, activeVideo?.publicId, activeVideo?.videoUrl]);

  useEffect(() => {
    if (!showLogoutConfirm) return undefined;
    const handleEscape = (event) => {
      if (event.key === "Escape") {
        setShowLogoutConfirm(false);
      }
    };
    document.addEventListener("keydown", handleEscape);
    return () => document.removeEventListener("keydown", handleEscape);
  }, [showLogoutConfirm]);

  const mainMenuItems = useMemo(
    () => buildMainSidebarMenuItems(token),
    [token],
  );

  const handleSidebarSelect = (id) => {
    handleSidebarMenuSelect(navigate, id, {
      token,
      profilePath: buildProfilePath(token, user),
      onUnhandled: (menuId) => setActiveMenu(menuId),
    });
  };

  const toggleFeedPlayback = useCallback(() => {
    const el = feedVideoRef.current;
    if (!el) return;
    if (el.paused) {
      setUserPaused(false);
      void el.play().catch(() => {});
    } else {
      setUserPaused(true);
      el.pause();
    }
  }, []);

  const closeDocumentPip = useCallback(() => {
    const win = docPipWindowRef.current;
    docPipWindowRef.current = null;
    setDocPipWindow(null);
    try {
      win?.close?.();
    } catch {
      /* already closed */
    }
  }, []);

  useEffect(() => {
    docPipWindowRef.current = docPipWindow;
  }, [docPipWindow]);

  useEffect(() => {
    if (!docPipWindow) return undefined;
    const onHide = () => {
      docPipWindowRef.current = null;
      setDocPipWindow(null);
    };
    docPipWindow.addEventListener("pagehide", onHide);
    return () => {
      docPipWindow.removeEventListener("pagehide", onHide);
    };
  }, [docPipWindow]);

  useEffect(() => {
    return () => {
      try {
        docPipWindowRef.current?.close?.();
      } catch {
        /* ignore */
      }
      docPipWindowRef.current = null;
    };
  }, []);

  const toggleFeedPictureInPicture = async () => {
    setFeedMoreMenuOpen(false);
    try {
      if (docPipWindowRef.current) {
        closeDocumentPip();
        return;
      }
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture?.();
      }
      if (isDocumentPipSupported()) {
        const pipWin = await openDocumentPipWindow({
          width: 320,
          height: 568,
        });
        docPipWindowRef.current = pipWin;
        setDocPipWindow(pipWin);
        return;
      }
      const el = feedVideoRef.current;
      if (!el || typeof el.requestPictureInPicture !== "function") return;
      await el.requestPictureInPicture();
    } catch {
      /* PiP không khả dụng hoặc trình duyệt chặn */
    }
  };

  const toggleFeedComments = useCallback(() => {
    // Guest cũng được xem panel bình luận (TikTok-style); đăng nhập chỉ khi muốn đăng.
    setFeedCommentsOpen((open) => !open);
  }, []);

  const openShareModal = useCallback(() => {
    if (!isVideoPublicId(activeVideo?.publicId)) return;
    if (activeVideo.mediaflowPlayback) {
      setShareVideo(activeVideo);
      return;
    }
    if (redirectGuestToLogin(navigate, token)) return;
    setShareModalOpen(true);
  }, [activeVideo, navigate, token]);

  const handleFeedLikeToggle = useCallback(() => {
    if (!isVideoPublicId(activeVideo?.publicId)) return;
    if (mediaflowVideo) {
      if (!token) navigate(interactionLogin);
      else void toggleInteraction('likes');
      return;
    }
    if (redirectGuestToLogin(navigate, token)) return;
    const next = !liked;
    const prevCount = Number(activeVideo.likeCount ?? 0);
    setLiked(next);
    patchVideoByPublicId(activeVideo.publicId, {
      likeCount: Math.max(0, prevCount + (next ? 1 : -1)),
    });
    const req = next
      ? apiClient.likeVideo(activeVideo.publicId, token)
      : apiClient.unlikeVideo(activeVideo.publicId, token);
    req.catch(() => {
      setLiked(!next);
      patchVideoByPublicId(activeVideo.publicId, { likeCount: prevCount });
    });
  }, [activeVideo, liked, navigate, patchVideoByPublicId, token, mediaflowVideo, interactionLogin, toggleInteraction]);

  return (
    <section className="flex h-dvh max-h-dvh min-h-0 w-full flex-col overflow-hidden bg-black text-zinc-100">
      <MobileFeedMenuDrawer
        open={mobileMenuOpen}
        onClose={() => setMobileMenuOpen(false)}
        token={token}
        user={user}
        activeFeedTab={activeFeedTab}
      />
      {mobileLayout && (
        <MobileFeedTopBar
          onMenuTap={() => setMobileMenuOpen(true)}
          feedTabs
          activeFeedTab={activeFeedTab}
          onFeedTabChange={(tab) => handleSidebarSelect(tab === "for-you" ? "latest" : tab)}
        />
      )}
      {isFriendsFeed && <div className="flex items-center justify-center gap-4 border-b border-zinc-900 px-4 py-2 text-sm">
        <strong>好友作品</strong>
        <Link to="/friends?view=list" className="rounded-md border border-zinc-700 px-3 py-1.5 text-zinc-300 hover:text-white">好友列表</Link>
      </div>}

      <div className="flex min-h-0 min-w-0 flex-1 flex-row overflow-hidden">
      <div className="hidden h-full min-h-0 shrink-0 overflow-hidden lg:flex">
        <Sidebar
          menuItems={mainMenuItems}
          activeMenu={activeMenu}
          onSelectMenu={handleSidebarSelect}
          token={token}
          user={user}
          onLogout={token ? onLogout : undefined}
        />
      </div>

      <div
        className={`relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden lg:flex-row ${
          feedCommentsOpen && !mobileLayout
            ? "lg:items-stretch"
            : "lg:items-center lg:justify-center"
        }`}
      >
        <div
          className={`relative flex min-h-0 min-w-0 flex-1 ${
            mobileLayout && videos.length === 0
              ? "flex-col items-center justify-center"
              : mobileLayout && videos.length > 0
                ? "flex-col items-stretch justify-stretch"
                : "items-stretch justify-stretch lg:items-center lg:justify-center"
          } ${
            feedCommentsOpen && !mobileLayout
              ? feedDockLandscape
                ? "min-w-0 px-1 py-0"
                : "min-w-0 px-1 py-0"
              : ""
          }`}
        >
          {!feedHydrated && videos.length === 0 ? (
            <div
              className={
                mobileLayout
                  ? "relative flex h-full w-full flex-1 flex-col items-center justify-center bg-black px-6 text-center"
                  : `relative flex ${FEED_STAGE_OUTER_WIDTH_CLASS} flex-col items-center justify-center overflow-hidden rounded-xl border border-white/10 bg-zinc-950 px-6 text-center sm:rounded-2xl`
              }
              style={mobileLayout ? undefined : { height: feedSlotHeightPx }}
              aria-busy="true"
              aria-label={t('feed.loadingFeed')}
            >
              <div
                className="h-10 w-10 animate-spin rounded-full border-2 border-zinc-700 border-t-rose-500"
                aria-hidden
              />
              <p className="mt-4 text-sm text-zinc-500">{t('feed.loadingEllipsis')}</p>
            </div>
          ) : videos.length === 0 ? (
            isFollowingFeed && mobileLayout && !feedFailed ? (
              <MobileFollowingEmptyState token={token} onFollowed={() => setFeedRetry(value => value + 1)} />
            ) : (
            <div
              className={
                mobileLayout
                  ? "relative flex h-full w-full flex-1 flex-col items-center justify-center bg-black px-6 text-center"
                  : `relative flex ${FEED_STAGE_OUTER_WIDTH_CLASS} flex-col items-center justify-center overflow-hidden rounded-xl border border-white/10 bg-zinc-950 px-6 text-center sm:rounded-2xl`
              }
              style={mobileLayout ? undefined : { height: feedSlotHeightPx }}
              aria-live="polite"
            >
              <IoVideocam
                className="mb-4 h-14 w-14 text-zinc-600"
                aria-hidden
              />
              {shareUnavailable ? <>
                <p role="alert" className="text-sm text-zinc-200">这条视频已撤回或不可用。</p>
                <Link to="/" className="mt-4 rounded-md bg-rose-600 px-4 py-2 text-white">返回 Feed</Link>
              </> : feedFailed ? <>
                <p role="alert" className="text-sm text-zinc-200">暂时无法读取视频列表。</p>
                <button type="button" className="mt-4 rounded-md bg-rose-600 px-4 py-2" onClick={() => setFeedRetry(value => value + 1)}>重试</button>
              </> : !token ? (
                <>
                  <p className="text-lg font-semibold text-zinc-100">
                    {t("forYou.emptyGuestTitle")}
                  </p>
                  <p className="mt-2 max-w-xs text-sm leading-relaxed text-zinc-400">
                    {t("forYou.emptyGuestDescription")}
                  </p>
                  <GuestLoginTrigger className="mt-6 inline-flex items-center justify-center rounded-full bg-red-600 px-6 py-2.5 text-sm font-semibold text-white transition hover:bg-red-500">
                    {t("nav.login")}
                  </GuestLoginTrigger>
                </>
              ) : isFriendsFeed ? (
                <><p className="text-base font-semibold">好友还没有发布作品</p><Link to="/explore" className="mt-3 text-sm text-rose-400">发现作者</Link></>
              ) : isFollowingFeed ? (
                <>
                  <p className="text-lg font-semibold text-zinc-100">
                    {t("forYou.emptyFollowingTitle")}
                  </p>
                  <p className="mt-2 max-w-sm text-sm leading-relaxed text-zinc-400">
                    {t("forYou.emptyFollowingDescription")}
                  </p>
                  <Link to="/explore" className="mt-4 rounded-md bg-rose-600 px-4 py-2 text-white">去发现作者</Link>
                </>
              ) : (
                <>
                  <p className="text-lg font-semibold text-zinc-100">
                    {t("forYou.emptyTitle")}
                  </p>
                  <p className="mt-2 max-w-sm text-sm leading-relaxed text-zinc-400">
                    {t("forYou.emptyDescription")}
                  </p>
                  <Link
                    to="/vibelystudio/upload"
                    className="mt-6 inline-flex items-center justify-center gap-2 rounded-full bg-red-600 px-6 py-2.5 text-sm font-semibold text-white transition hover:bg-red-500"
                  >
                    <MdOutlineFileUpload className="text-lg" aria-hidden />
                    {t("forYou.uploadVideo")}
                  </Link>
                </>
              )}
            </div>
            )
          ) : (
            <>
            <div
              ref={mobileLayout ? mobileFeedSlotRef : undefined}
              className={
                mobileLayout
                  ? "relative min-h-0 w-full flex-1 flex flex-row overflow-hidden"
                  : feedCommentsOpen && !mobileLayout && feedDockLandscape
                    ? "relative flex h-full min-h-0 w-full items-center justify-start"
                    : "relative flex h-full min-h-0 w-full items-center justify-center"
              }
            >
              <div
                className={
                  mobileLayout
                    ? "contents"
                    : // Hug stage height and pin action rail to the bottom (TikTok).
                      // h-full + justify-end was a no-op when the rail collapsed to content height.
                      "vibely-feed-stage-cluster flex shrink-0 items-end"
                }
              >
              <div
                className={
                  mobileLayout
                    ? "vibely-keep-dark relative min-h-0 flex-1 overflow-hidden bg-black"
                    : feedCommentsOpen && !mobileLayout && feedDockLandscape
                      ? "relative flex min-h-0 w-auto flex-col items-start justify-center max-lg:h-full max-lg:w-full max-lg:flex-1"
                      : feedCommentsOpen && !mobileLayout
                        ? "relative flex min-h-0 w-auto flex-col items-center justify-center max-lg:h-full max-lg:w-full max-lg:flex-1"
                        : "relative max-lg:h-full max-lg:w-full max-lg:flex-1 lg:w-auto lg:shrink-0"
                }
              >
                <FeedPhoneStage
                  mobileFullBleed={mobileLayout}
                  videos={videos}
                  activeIndex={activeIndex}
                  setActiveIndex={setActiveIndex}
                  feedSlotHeightPx={activeFeedSlotHeightPx}
                  virtualFeedRef={virtualFeedRef}
                  loadMoreFeed={loadMoreFeed}
                  feedVideoRef={feedVideoRef}
                  feedVolume={feedVolume}
                  setFeedVolume={setFeedVolume}
                  feedSoundOn={feedSoundOn}
                  setFeedSoundOn={setFeedSoundOn}
                  playbackMuted={playbackMuted}
                  feedMoreMenuOpen={feedMoreMenuOpen}
                  setFeedMoreMenuOpen={setFeedMoreMenuOpen}
                  feedVideoQuality={feedVideoQuality}
                  feedPlaybackSpeed={feedPlaybackSpeed}
                  setFeedPlaybackSpeed={setFeedPlaybackSpeed}
                  feedAutoScrollEnabled={feedAutoScrollEnabled}
                  setFeedAutoScrollEnabled={setFeedAutoScrollEnabled}
                  toggleFeedPlayback={toggleFeedPlayback}
                  userPaused={userPaused}
                  toggleFeedPictureInPicture={toggleFeedPictureInPicture}
                  feedDefaultAuthorAvatar={FEED_DEFAULT_AUTHOR_AVATAR}
                  thumbnailFallbackUrl={undefined}
                  onActiveFeedPlaybackTick={onActiveFeedPlaybackTick}
                  onActiveFeedPlaybackEnded={onActiveFeedPlaybackEnded}
                  commentsDockOpen={feedCommentsOpen}
                  onStageWideChange={setStageWide}
                  contextMenuToken={token}
                  onVideoContextShare={handleVideoContextShare}
                  onVideoContextCopyLink={handleVideoContextCopyLink}
                  selfReposted={reposted}
                  selfRepostAvatarUrl={user?.avatarUrl}
                  selfRepostDisplayName={user?.displayName}
                  selfRepostUsername={user?.username}
                  selfRepostProfilePath={
                    user?.username ? buildProfilePath(token, user) : undefined
                  }
                  onSelfUnrepost={handleRepostToggle}
                  selfRepostBusy={repostBusy}
                  onNotInterested={handleNotInterested}
                  reportToken={token}
                  onReportRequireAuth={(publicId) => {
                    if (!token) {
                      navigate("/login?" + new URLSearchParams({ redirect_url: publicId ? "/watch/" + publicId : "/" }));
                    }
                  }}
                  onReportSubmitted={(publicId) => {
                    if (publicId) markVideoNotInterested(publicId);
                  }}
                  showAuthorFollow={
                    showActiveAuthorFollowBadge && !showActiveAuthorFollowSuccess
                  }
                  authorFollowBusy={
                    followBusyAuthorId === Number(activeVideo?.authorId)
                  }
                  onAuthorFollow={handleActiveAuthorFollow}
                />
                <BookmarkSaveToast
                  open={bookmarkToastOpen}
                  onManage={openBookmarkManagePopover}
                  onDismiss={() => setBookmarkToastOpen(false)}
                />
                {repostToastOpen ? (
                  <div
                    className="pointer-events-none absolute inset-x-0 top-4 z-60 flex justify-center px-4"
                    role="status"
                  >
                    <span className="rounded-md bg-black/80 px-4 py-2 text-sm font-semibold text-white shadow-lg backdrop-blur-sm">
                      {t('watch.repostedToast')}
                    </span>
                  </div>
                ) : null}
                {notInterestedToastOpen ? (
                  <div
                    className="pointer-events-none absolute inset-x-0 top-4 z-60 flex justify-center px-4"
                    role="status"
                  >
                    <span className="rounded-lg bg-black/70 px-5 py-2.5 text-center text-sm font-medium text-white shadow-lg backdrop-blur-sm">
                      {FEED_NOT_INTERESTED_TOAST_MESSAGE}
                    </span>
                  </div>
                ) : null}
              <div className="pointer-events-none absolute inset-x-0 bottom-0 z-15 h-28 bg-linear-to-t from-black/80 via-black/35 to-transparent max-lg:block lg:hidden" />
              {!mobileLayout ? (
                <FeedChevronNav
                  activeIndex={activeIndex}
                  videoCount={videos.length}
                  onStep={requestFeedStep}
                  busy={feedStepBusy}
                  className="vibely-feed-chrome-rail vibely-keep-dark pointer-events-auto absolute right-3 top-1/2 z-40 flex -translate-y-1/2 flex-col items-center gap-0.5 bg-transparent"
                />
              ) : null}
              <fieldset
                aria-label="视频互动"
                className={
                  mobileLayout
                    ? `vibely-feed-chrome-rail vibely-keep-dark pointer-events-auto absolute right-2 bottom-20 z-40 flex flex-col items-center gap-1 bg-transparent${
                        feedCommentsOpen ? " hidden" : ""
                      }`
                    : "vibely-feed-chrome-rail vibely-keep-dark pointer-events-auto absolute right-3 bottom-20 z-40 flex flex-col items-center gap-1 bg-transparent"
                }
              >
                <div className={FEED_ACTION_ITEM_CLASS}>
                  <button
                    type="button"
                    className={FEED_ROUND_ICON_BUTTON}
                    aria-pressed={videoLiked}
                    aria-label={videoLiked ? t("feed.unlike") : t("feed.like")}
                    disabled={interactionDisabled}
                    onClick={handleFeedLikeToggle}
                  >
                    <IoHeart
                      className={videoLiked ? "text-red-500" : "text-white"}
                      aria-hidden
                    />
                  </button>
                  <span className="text-[11px] leading-none text-white">
                    {formatCompactCount(activeVideo?.likeCount)}
                  </span>
                </div>
                <div className={FEED_ACTION_ITEM_CLASS}>
                  <button
                    type="button"
                    data-testid="feed-comment-button"
                    className={`${FEED_ROUND_ICON_BUTTON} ${feedCommentsOpen ? "opacity-80" : ""}`}
                    aria-label={t("feed.comment")}
                    aria-expanded={feedCommentsOpen}
                    onClick={toggleFeedComments}
                  >
                    <FaComment className="text-[20px] text-white" aria-hidden />
                  </button>
                  <span className="text-[11px] leading-none text-white">
                    {formatCompactCount(activeVideo?.commentCount)}
                  </span>
                </div>
                <div className={FEED_ACTION_ITEM_CLASS}>
                  <button
                    ref={bookmarkButtonRef}
                    type="button"
                    className={FEED_ROUND_ICON_BUTTON}
                    aria-pressed={videoBookmarked}
                    aria-label={
                      videoBookmarked ? t("feed.unbookmark") : t("feed.bookmark")
                    }
                    disabled={interactionDisabled}
                    onClick={handleBookmarkToggle}
                  >
                    <IoBookmark
                      className={
                        videoBookmarked
                          ? "text-[20px] text-[#FACE15]"
                          : "text-[20px] text-white"
                      }
                      aria-hidden
                    />
                  </button>
                  <span className="text-[11px] leading-none text-white">
                    {formatCompactCount(activeVideo?.bookmarkCount)}
                  </span>
                </div>
                <div className={FEED_ACTION_ITEM_CLASS}>
                  <button
                    type="button"
                    className={FEED_ROUND_ICON_BUTTON}
                    aria-label={t("feed.share")}
                    aria-expanded={mediaflowVideo ? Boolean(shareVideo) : shareModalOpen}
                    onClick={openShareModal}
                  >
                    <IoArrowRedo className="text-[20px]" aria-hidden />
                  </button>
                  {!mediaflowVideo && <span className="text-[11px] leading-none text-white">
                    {formatCompactCount(activeVideo?.shareCount)}
                  </span>}
                </div>
              </fieldset>
              {mediaflowVideo && interactions.error && <div className="vibely-keep-dark absolute right-14 bottom-20 z-50 flex items-center gap-2 rounded-md bg-black/90 px-3 py-2 text-xs text-white">
                <p role="alert">{interactions.error}</p>
                <button type="button" className="font-semibold underline" onClick={interactions.retry}>重试读取</button>
              </div>}
              </div>
              </div>
            </div>
            </>
          )}
        </div>

        {mediaflowVideo ? (feedCommentsOpen && <MediaFlowFeedComments
          key={activeVideo.publicId}
          video={activeVideo}
          mobileSheet={mobileLayout}
          mobileSheetHeightPx={mobileCommentsLayout.sheetH}
          onClose={() => setFeedCommentsOpen(false)}
          patchVideo={patchVideoByPublicId}
          loginHref={commentLogin}
        />) : <FeedCommentsPanel
          open={feedCommentsOpen && videos.length > 0}
          mobileSheet={mobileLayout}
          mobileSheetHeightPx={mobileCommentsLayout.sheetH}
          activeVideo={activeVideo}
          comments={feedComments}
          setComments={setFeedComments}
          loading={feedCommentsLoading}
          error={feedCommentsError}
          token={token}
          user={user}
          commentDraft={commentDraft}
          setCommentDraft={setCommentDraft}
          commentPostError={commentPostError}
          setCommentPostError={setCommentPostError}
          onClose={() => setFeedCommentsOpen(false)}
          onCommentCountChange={() => {
            const prevCc = Number(activeVideo?.commentCount ?? 0);
            if (activeVideo?.publicId) {
              patchVideoByPublicId(activeVideo.publicId, {
                commentCount: prevCc + 1,
              });
            }
          }}
          formatCompactCount={formatCompactCount}
          formatRelativeTimeVi={formatRelativeTimeVi}
        />}

      </div>
      </div>

      {mobileLayout ? (
        <div className="shrink-0 lg:hidden">
          <MobileFeedBottomNav
            token={token}
            user={user}
            activeId="latest"
            onSelectMenu={handleSidebarSelect}
          />
        </div>
      ) : null}

      {showLogoutConfirm ? (
        <div className="fixed inset-0 z-30 flex items-center justify-center bg-black/55 px-4">
          <div className="w-full max-w-sm rounded-xl bg-zinc-800 p-6 text-center shadow-2xl">
            <p className="text-2xl font-bold leading-snug">
              {t('common.logoutConfirm')}
            </p>
            <div className="mt-5 grid grid-cols-2 gap-3 text-base">
              <button
                className="rounded-md bg-zinc-700 py-2 font-semibold text-zinc-200 hover:bg-zinc-600"
                onClick={() => setShowLogoutConfirm(false)}
              >
                {t('common.cancel')}
              </button>
              <button
                className="rounded-md border border-red-500 py-2 font-semibold text-red-400 hover:bg-red-500/10"
                onClick={() => {
                  setShowLogoutConfirm(false);
                  onLogout();
                }}
              >
                {t('common.logout')}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      <BookmarkCollectionPopover
        open={bookmarkManageOpen}
        anchorRef={bookmarkButtonRef}
        onCreateCollection={openNewCollectionModal}
        onClose={() => setBookmarkManageOpen(false)}
      />

      <NewCollectionModal
        open={newCollectionOpen}
        onClose={() => setNewCollectionOpen(false)}
        token={token}
        initialPickVideoId={activeVideo?.publicId ?? null}
      />

      <VideoShareModal
        open={shareModalOpen}
        onClose={() => setShareModalOpen(false)}
        videoId={activeVideo?.publicId}
        authorUsername={activeVideo?.authorUsername}
        videoTitle={activeVideo?.title ?? ""}
        token={token}
        onShareCountChange={(shareCount) => {
          const vid = activeVideo?.publicId;
          if (!vid) return;
          if (shareCount != null) {
            patchVideoByPublicId(vid, { shareCount });
            return;
          }
          patchVideoByPublicId(vid, {
            shareCount: Number(activeVideo?.shareCount ?? 0) + 1,
          });
        }}
      />
      {shareVideo && <ShareLinkDialog key={shareVideo.publicId} video={shareVideo} onClose={() => setShareVideo(null)} />}

      {docPipWindow?.document?.body
        ? createPortal(
            <FeedFloatingPlayer
              sourceVideoRef={feedVideoRef}
              activeVideo={activeVideo}
              activeIndex={activeIndex}
              videoCount={videos.length}
              liked={videoLiked}
              bookmarked={videoBookmarked}
              muted={playbackMuted}
              onToggleMute={() => {
                setSoundUnlocked(true);
                setFeedSoundOn((on) => !on);
              }}
              onLike={handleFeedLikeToggle}
              onBookmark={handleBookmarkToggle}
              onShare={openShareModal}
              onStep={requestFeedStep}
              stepBusy={feedStepBusy}
            />,
            docPipWindow.document.body,
          )
        : null}
    </section>
  );
}
