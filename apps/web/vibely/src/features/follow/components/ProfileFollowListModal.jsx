import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  IoClose,
  IoPeopleOutline,
  IoPersonOutline,
  IoSparklesOutline,
} from "react-icons/io5";
import { apiClient } from "@/shared/api/client";
import { ProfileFollowListSkeleton } from "@/features/profile/components/ProfilePageSkeleton.jsx";

const DEFAULT_AVATAR_URL = "/images/users/default-avatar.jpeg";
const FOLLOW_LIST_PAGE_SIZE = 20;
const EMPTY_LIST_STATE = Object.freeze({
  items: [],
  page: 0,
  hasNext: false,
  loaded: false,
  loading: false,
  loadingMore: false,
  error: "",
  usernameKey: "",
  busyIds: {},
});

const FOLLOW_TABS = Object.freeze([
  { id: "following", labelKey: "followList.tabs.following" },
  { id: "followers", labelKey: "followList.tabs.followers" },
  { id: "friends", labelKey: "followList.tabs.friends" },
  { id: "suggested", labelKey: "followList.tabs.suggested" },
]);

function normalizeUsernameKey(value) {
  return String(value ?? "")
    .trim()
    .replace(/^@/, "")
    .toLowerCase();
}

function buildProfileHref(username) {
  const normalized = normalizeUsernameKey(username);
  return normalized ? `/@${encodeURIComponent(normalized)}` : "/profile";
}

function createListState() {
  return {
    items: [],
    page: 0,
    hasNext: false,
    loaded: false,
    loading: false,
    loadingMore: false,
    error: "",
    usernameKey: "",
    busyIds: {},
  };
}

function updateFollowStateInLists(prev, userId, followedByViewer) {
  return {
    followers: {
      ...prev.followers,
      items: prev.followers.items.map((item) =>
        item.id === userId ? { ...item, followedByViewer } : item,
      ),
    },
    following: {
      ...prev.following,
      items: prev.following.items.map((item) =>
        item.id === userId ? { ...item, followedByViewer } : item,
      ),
    },
  };
}

function applyBusyState(prev, userId, busy) {
  const apply = (list) => ({
    ...list,
    busyIds: busy
      ? { ...list.busyIds, [userId]: true }
      : Object.fromEntries(
          Object.entries(list.busyIds).filter(([key]) => String(key) !== String(userId)),
        ),
  });
  return {
    followers: apply(prev.followers),
    following: apply(prev.following),
  };
}

function mergeBusyIds(...groups) {
  return Object.assign({}, ...groups);
}

function buildDerivedList(baseList, items, overrides = {}) {
  return {
    ...EMPTY_LIST_STATE,
    items,
    loaded: true,
    usernameKey: baseList.usernameKey,
    busyIds: baseList.busyIds,
    ...overrides,
  };
}

function emptyStateContent(tab, isOwnProfile, t) {
  const subject = isOwnProfile
    ? t("followList.empty.subjectYou")
    : t("followList.empty.subjectThem");
  switch (tab) {
    case "followers":
      return {
        icon: IoPeopleOutline,
        title: t("followList.empty.followersTitle"),
        description: t("followList.empty.followersDesc", { subject }),
      };
    case "friends":
      return {
        icon: IoPeopleOutline,
        title: t("followList.empty.friendsTitle"),
        description: isOwnProfile
          ? t("followList.empty.friendsOwn")
          : t("followList.empty.friendsOther"),
      };
    case "suggested":
      return {
        icon: IoSparklesOutline,
        title: t("followList.empty.suggestedTitle"),
        description: isOwnProfile
          ? t("followList.empty.suggestedOwn")
          : t("followList.empty.suggestedOther"),
      };
    case "following":
    default:
      return {
        icon: IoPersonOutline,
        title: t("followList.empty.followingTitle"),
        description: isOwnProfile
          ? t("followList.empty.followingOwn")
          : t("followList.empty.followingOther"),
      };
  }
}

function FollowEmptyState({ tab, isOwnProfile }) {
  const { t } = useTranslation();
  const { icon: Icon, title, description } = emptyStateContent(tab, isOwnProfile, t);
  return (
    <div className="flex h-full flex-col items-center justify-center px-6 py-12 text-center">
      <span className="mb-5 flex h-20 w-20 items-center justify-center rounded-full border border-white/10 bg-white/3 text-zinc-200">
        <Icon className="text-5xl" aria-hidden />
      </span>
      <p className="text-[28px] font-bold text-white">{title}</p>
      <p className="mt-2 max-w-[320px] text-sm leading-6 text-zinc-400">{description}</p>
    </div>
  );
}

function FollowListRow({
  item,
  token,
  activeTab,
  busy,
  onToggleFollow,
  onClose,
}) {
  const { t } = useTranslation();
  const name =
    String(item?.displayName ?? item?.username ?? t("followList.defaultUser")).trim() ||
    t("followList.defaultUser");
  const handleFollowClick = (event) => {
    event.preventDefault();
    event.stopPropagation();
    void onToggleFollow(item);
  };

  return (
    <Link
      to={buildProfileHref(item?.username)}
      onClick={onClose}
      className="flex items-center gap-3 rounded-xl px-3 py-3 transition hover:bg-white/5"
    >
      <img
        className="h-12 w-12 shrink-0 rounded-full object-cover ring-1 ring-white/10"
        src={String(item?.avatarUrl ?? "").trim() || DEFAULT_AVATAR_URL}
        alt=""
        onError={(e) => {
          e.currentTarget.src = DEFAULT_AVATAR_URL;
        }}
      />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold text-white">{name}</p>
        <p className="truncate text-xs text-zinc-400">@{item?.username ?? "-"}</p>
      </div>
      {token && !item?.self ? (
        <button
          type="button"
          disabled={busy}
          onClick={handleFollowClick}
          className={`min-w-[96px] rounded-lg px-3 py-2 text-sm font-semibold transition ${
            item?.followedByViewer
              ? "border border-zinc-700 bg-zinc-800 text-zinc-100 hover:bg-zinc-700"
              : "bg-[#FE2C55] text-white hover:bg-[#ea284f]"
          } ${busy ? "cursor-wait opacity-70" : "cursor-pointer"}`}
        >
          {busy
            ? t("followList.saving")
            : item?.followedByViewer
              ? t("followList.following")
              : activeTab === "followers" || activeTab === "suggested"
                ? t("followList.followBack")
                : t("followList.follow")}
        </button>
      ) : null}
    </Link>
  );
}

export function ProfileFollowListModal({
  open,
  onClose,
  username,
  displayName,
  activeTab,
  onTabChange,
  followingCount = 0,
  followerCount = 0,
  token,
  onRequireLogin,
  isOwnProfile = false,
  viewerUsername,
}) {
  const { t } = useTranslation();
  const usernameKey = useMemo(() => normalizeUsernameKey(username), [username]);
  const current = useRef(usernameKey)
  current.current = usernameKey
  const [lists, setLists] = useState(() => ({
    followers: createListState(),
    following: createListState(),
  }));

  const derivedLists = useMemo(() => {
    const followers = lists.followers;
    const following = lists.following;
    const followingIds = new Set(
      following.items.map((item) => item?.id).filter(Boolean),
    );
    const followerIds = new Set(
      followers.items.map((item) => item?.id).filter(Boolean),
    );
    const friends = followers.items.filter((item) =>
      followingIds.has(item?.id),
    );
    const suggested = followers.items.filter(
      (item) => !followingIds.has(item?.id),
    );
    const busyIds = mergeBusyIds(followers.busyIds, following.busyIds);
    const derivedMeta = {
      loaded: followers.loaded && following.loaded,
      loading:
        (!followers.loaded && followers.loading) ||
        (!following.loaded && following.loading),
      loadingMore: followers.loadingMore || following.loadingMore,
      error: followers.error || following.error,
      usernameKey,
      busyIds,
    };
    return {
      friends: buildDerivedList(
        { usernameKey, busyIds },
        friends.filter((item) => followerIds.has(item?.id)),
        derivedMeta,
      ),
      suggested: buildDerivedList({ usernameKey, busyIds }, suggested, derivedMeta),
    };
  }, [lists.followers, lists.following, usernameKey]);

  const activeList =
    activeTab === "friends" || activeTab === "suggested"
      ? derivedLists[activeTab]
      : lists[activeTab] ?? EMPTY_LIST_STATE;

  const tabCounts = useMemo(
    () => ({
      following: Number(followingCount ?? 0),
      followers: Number(followerCount ?? 0),
      friends: derivedLists.friends.items.length,
      suggested: derivedLists.suggested.items.length,
    }),
    [derivedLists.friends.items.length, derivedLists.suggested.items.length, followerCount, followingCount],
  );

  useEffect(() => {
    if (!open) {
      return undefined;
    }
    const handleEscape = (event) => {
      if (event.key === "Escape") onClose?.();
    };
    document.addEventListener("keydown", handleEscape);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", handleEscape);
      document.body.style.overflow = previousOverflow;
    };
  }, [open, onClose]);

  useEffect(() => {
    setLists({
      followers: createListState(),
      following: createListState(),
    });
  }, [usernameKey]);

  const fetchListPage = useCallback(
    async (tab, page, append = false, cursor = null) => {
      if (!usernameKey) return;
      setLists((prev) => ({
        ...prev,
        [tab]: {
          ...prev[tab],
          loading: !append,
          loadingMore: append,
          error: "",
          usernameKey,
        },
      }));
      try {
        const loader =
          tab === "followers"
            ? apiClient.getProfileFollowers
            : apiClient.getProfileFollowing;
        const data = await loader(usernameKey, {
          page,
          size: FOLLOW_LIST_PAGE_SIZE,
          token,
          ...(cursor ? { cursor } : {}),
        });
        if (current.current !== usernameKey) return
        const incomingItems = (Array.isArray(data?.items) ? data.items : []).map((item) => ({
          ...item,
          self: item.self || Boolean(viewerUsername && item.username === viewerUsername),
        }))
        setLists((prev) => ({
          ...prev,
          [tab]: {
            ...prev[tab],
            items: append ? [...prev[tab].items, ...incomingItems] : incomingItems,
            page: Number(data?.page ?? page),
            nextCursor: data?.nextCursor ?? null,
            hasNext: Boolean(data?.hasNext),
            loaded: true,
            loading: false,
            loadingMore: false,
            error: "",
            usernameKey,
          },
        }));
      } catch (error) {
        if (current.current !== usernameKey) return
        setLists((prev) => ({
          ...prev,
          [tab]: {
            ...prev[tab],
            loading: false,
            loadingMore: false,
            error: error?.message || t("followList.loadError"),
            usernameKey,
          },
        }));
      }
    },
    [t, token, usernameKey, viewerUsername],
  );

  useEffect(() => {
    if (!open || !usernameKey) return;
    if (!lists.following.loaded && !lists.following.loading) {
      void fetchListPage("following", 0, false);
    }
    if (!lists.followers.loaded && !lists.followers.loading) {
      void fetchListPage("followers", 0, false);
    }
  }, [
    fetchListPage,
    lists.followers.loaded,
    lists.followers.loading,
    lists.following.loaded,
    lists.following.loading,
    open,
    usernameKey,
  ]);

  const handleLoadMore = useCallback(() => {
    if (!activeList.hasNext || activeList.loading || activeList.loadingMore) return;
    void fetchListPage(activeTab, Number(activeList.page ?? 0) + 1, true, activeList.nextCursor);
  }, [activeList.hasNext, activeList.loading, activeList.loadingMore, activeList.page, activeList.nextCursor, activeTab, fetchListPage]);

  const handleToggleFollow = useCallback(
    async (item) => {
      const userId = item?.id;
      if (!userId) return;
      if (!token) {
        onRequireLogin?.();
        return;
      }
      if (item?.self) return;
      const nextFollowedState = !item?.followedByViewer;
      setLists((prev) => applyBusyState(updateFollowStateInLists(prev, userId, nextFollowedState), userId, true));
      try {
        if (nextFollowedState) {
          await apiClient.follow(userId, token);
        } else {
          await apiClient.unfollow(userId, token);
        }
        setLists((prev) => applyBusyState(prev, userId, false));
      } catch {
        setLists((prev) => applyBusyState(updateFollowStateInLists(prev, userId, !nextFollowedState), userId, false));
      }
    },
    [onRequireLogin, token],
  );

  if (!open || !usernameKey) return null;

  return (
    <div
      className="fixed inset-0 z-130 flex items-center justify-center bg-black/60 px-4 py-6"
      role="presentation"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="profile-follow-list-title"
        className="flex h-[min(78vh,720px)] w-full max-w-[520px] flex-col overflow-hidden rounded-[22px] border border-white/10 bg-[#1f1f1f] text-zinc-100 shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="relative border-b border-white/10 px-6 pb-4 pt-5">
          <h2 id="profile-follow-list-title" className="truncate pr-10 text-2xl font-bold text-white">
            {displayName || usernameKey}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("followList.closeAria")}
            className="absolute right-4 top-4 flex h-10 w-10 cursor-pointer items-center justify-center rounded-full text-zinc-300 transition hover:bg-white/10 hover:text-white"
          >
            <IoClose className="text-2xl" aria-hidden />
          </button>
          <div className="mt-4 grid w-full grid-cols-4 items-stretch border-b border-white/10 text-[12px] text-zinc-400 sm:text-[13px]">
            {FOLLOW_TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => onTabChange?.(tab.id)}
                className={`flex min-w-0 items-center justify-center gap-1 px-1 pb-3 text-center leading-tight transition ${
                  activeTab === tab.id
                    ? "border-b border-white text-white"
                    : "hover:text-zinc-200"
                }`}
              >
                <span className="truncate max-w-full whitespace-nowrap">{t(tab.labelKey)}</span>
                {tab.id !== "suggested" ? <span className="whitespace-nowrap">{tabCounts[tab.id] ?? 0}</span> : null}
              </button>
            ))}
          </div>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-2 py-3">
          {activeList.loading ? (
            <ProfileFollowListSkeleton />
          ) : activeList.error ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 px-4 py-12 text-center">
              <p className="text-sm text-zinc-300">{activeList.error}</p>
              <button
                type="button"
                onClick={() => void fetchListPage(activeTab, 0, false)}
                className="rounded-full bg-zinc-800 px-4 py-2 text-sm font-semibold text-white hover:bg-zinc-700"
              >
                {t("common.retry")}
              </button>
            </div>
          ) : activeList.items.length === 0 ? (
            <FollowEmptyState tab={activeTab} isOwnProfile={isOwnProfile} />
          ) : (
            <div className="space-y-1">
              {activeList.items.map((item) => (
                <FollowListRow
                  key={`${activeTab}-${item.id ?? item.username}`}
                  item={item}
                  token={token}
                  activeTab={activeTab}
                  busy={Boolean(activeList.busyIds?.[item.id])}
                  onToggleFollow={handleToggleFollow}
                  onClose={onClose}
                />
              ))}
            </div>
          )}
        </div>

        {activeList.items.length > 0 &&
        (activeTab === "following" || activeTab === "followers") ? (
          <div className="border-t border-white/10 px-5 py-4">
            {activeList.hasNext ? (
              <button
                type="button"
                onClick={handleLoadMore}
                disabled={activeList.loadingMore}
                className="w-full rounded-full bg-zinc-800 px-4 py-3 text-sm font-semibold text-white transition hover:bg-zinc-700 disabled:cursor-wait disabled:opacity-70"
              >
                {activeList.loadingMore ? t("followList.loadingMore") : t("followList.loadMore")}
              </button>
            ) : (
              <p className="text-center text-xs text-zinc-500">{t("followList.endOfList")}</p>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}
