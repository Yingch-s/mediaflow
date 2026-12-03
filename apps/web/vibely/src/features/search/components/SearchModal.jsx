import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { IoClose } from "react-icons/io5";
import { useSearch } from "@/features/search/hooks/useSearch";
import { useSearchHistory } from "@/features/search/hooks/useSearchHistory";
import { useSearchNavigation } from "@/features/search/hooks/useSearchNavigation";
import { useAuth } from "@/features/auth/hooks/useAuth";
import { SearchInput } from "@/features/search/components/SearchInput";
import {
  buildSearchNavItems,
  SearchSuggestionList,
} from "@/features/search/components/SearchSuggestionList";
import {
  buildHashtagHref,
  buildProfileHref,
  buildVideoHref,
  normalizeSearchQuery,
} from "@/features/search/utils/searchUtils";

export function SearchModal({ open, onClose }) {
  const { t } = useTranslation();
  const { token } = useAuth();
  const inputRef = useRef(null);
  const [activeKey, setActiveKey] = useState(null);

  const { goToSearchResults, navigateTo } = useSearchNavigation({
    onBeforeNavigate: onClose,
  });

  const {
    query,
    setQuery,
    debouncedQuery,
    suggest,
    loading,
    error,
    isEmpty,
    showHistory,
    refresh,
  } = useSearch({ enabled: open, token });

  const {
    items: historyItems,
    loading: historyLoading,
    removingId: historyRemovingId,
    remove: removeHistoryItem,
    canUseHistory,
  } = useSearchHistory({
    token,
    enabled: false,
  });

  const navItems = useMemo(() => {
    const base = buildSearchNavItems({
      showHistory,
      historyItems: canUseHistory ? historyItems : [],
      suggest,
    });
    const q = normalizeSearchQuery(debouncedQuery);
    if (!showHistory && q) {
      return [
        { key: `search-all-${q}`, type: "search", payload: { query: q } },
        ...base,
      ];
    }
    return base;
  }, [canUseHistory, debouncedQuery, historyItems, showHistory, suggest]);

  useEffect(() => {
    if (!open) return undefined;
    const timer = window.setTimeout(() => inputRef.current?.focus(), 50);
    return () => {
      window.clearTimeout(timer);
    };
  }, [open]);

  useEffect(() => {
    if (!open) {
      setQuery("");
      setActiveKey(null);
    }
  }, [open, setQuery]);

  useEffect(() => {
    setActiveKey(navItems[0]?.key ?? null);
  }, [debouncedQuery, navItems]);

  const commitSearch = useCallback(
    async (rawQuery) => {
      await goToSearchResults(rawQuery);
    },
    [goToSearchResults],
  );

  const activateItem = useCallback(
    (item) => {
      if (!item) return;
      if (item.type === "history") {
        void goToSearchResults(item.payload?.query ?? "");
        return;
      }
      if (item.type === "search" || item.type === "trending") {
        void goToSearchResults(
          item.payload?.query ?? item.payload?.keyword ?? "",
        );
        return;
      }
      if (item.type === "user") {
        void navigateTo(
          item.payload?.username,
          buildProfileHref(item.payload?.username),
        );
        return;
      }
      if (item.type === "hashtag") {
        void navigateTo(item.payload?.tag, buildHashtagHref(item.payload?.tag));
        return;
      }
      if (item.type === "video") {
        void navigateTo(
          item.payload?.title || item.payload?.description || query,
          buildVideoHref(item.payload?.publicId),
        );
      }
    },
    [goToSearchResults, navigateTo, query],
  );

  const moveActive = useCallback(
    (delta) => {
      if (!navItems.length) return;
      const currentIndex = navItems.findIndex((row) => row.key === activeKey);
      const nextIndex =
        currentIndex < 0
          ? delta > 0
            ? 0
            : navItems.length - 1
          : (currentIndex + delta + navItems.length) % navItems.length;
      setActiveKey(navItems[nextIndex]?.key ?? null);
    },
    [activeKey, navItems],
  );

  const handleInputKeyDown = (event) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      moveActive(1);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      moveActive(-1);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      const active = navItems.find((row) => row.key === activeKey);
      if (active) {
        void activateItem(active);
        return;
      }
      void commitSearch(query);
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      onClose?.();
    }
  };

  useEffect(() => {
    if (!open) return undefined;
    const onDocKeyDown = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose?.();
      }
    };
    document.addEventListener("keydown", onDocKeyDown);
    return () => document.removeEventListener("keydown", onDocKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const normalizedQuery = normalizeSearchQuery(debouncedQuery);

  // Docked beside collapsed nav (TikTok-style) — no fullscreen blur overlay.
  return (
    <aside
      role="dialog"
      aria-modal="false"
      aria-labelledby="vibely-search-title"
      className="flex h-full min-h-0 w-[min(calc(100vw-72px),348px)] shrink-0 flex-col overflow-hidden border-r border-zinc-900 bg-[#121212] text-zinc-100"
    >
      <header className="shrink-0 px-4 pb-3 pt-4 sm:px-5 sm:pt-5">
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2
            id="vibely-search-title"
            className="text-[22px] font-bold leading-none tracking-tight text-white"
          >
            {t("searchUi.title")}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("common.close")}
            className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full border border-zinc-500 bg-zinc-800/80 text-zinc-200 transition hover:border-zinc-400 hover:bg-zinc-700 hover:text-white"
          >
            <IoClose className="text-lg" aria-hidden />
          </button>
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void commitSearch(query);
          }}
        >
          <SearchInput
            ref={inputRef}
            value={query}
            onChange={setQuery}
            onClear={() => setQuery("")}
            onKeyDown={handleInputKeyDown}
          />
        </form>
      </header>

      {isEmpty && normalizedQuery ? (
        <div className="flex flex-1 flex-col px-4 py-6">
          <p className="text-center text-sm text-zinc-500">
            {t("searchUi.noQuickSuggestions", { query: normalizedQuery })}
          </p>
          <button
            type="button"
            onClick={() => void commitSearch(normalizedQuery)}
            className="mt-4 w-full cursor-pointer rounded-lg bg-zinc-900 py-3 text-sm font-semibold text-white transition hover:bg-zinc-800"
          >
            {t("searchUi.seeAllResults")}
          </button>
        </div>
      ) : (
        <SearchSuggestionList
          showHistory={showHistory}
          historyItems={canUseHistory ? historyItems : []}
          historyLoading={historyLoading}
          onHistorySelect={(row) => void goToSearchResults(row?.query ?? "")}
          onRemoveHistory={(row) => void removeHistoryItem(row)}
          removingHistoryId={historyRemovingId}
          suggest={suggest}
          loading={loading}
          error={error}
          isEmpty={isEmpty}
          activeKey={activeKey}
          onSearchAllSelect={(q) => void goToSearchResults(q)}
          searchAllQuery={!showHistory ? normalizedQuery : ""}
          onTrendingSelect={(row) =>
            void goToSearchResults(row?.keyword ?? "")
          }
          onUserSelect={(row) =>
            void navigateTo(row?.username, buildProfileHref(row?.username))
          }
          onHashtagSelect={(row) =>
            void navigateTo(row?.tag, buildHashtagHref(row?.tag))
          }
          onVideoSelect={(row) =>
            void navigateTo(
              row?.title || row?.description || query,
              buildVideoHref(row?.publicId),
            )
          }
        />
      )}

      {showHistory && !canUseHistory ? (
        <p className="px-5 pb-4 text-center text-xs text-zinc-500">
          {t("searchUi.loginToSaveHistory")}
        </p>
      ) : null}

      {error && debouncedQuery ? (
        <div className="shrink-0 border-t border-zinc-800 px-4 py-3">
          <button
            type="button"
            onClick={() => void refresh()}
            className="w-full cursor-pointer rounded-full bg-zinc-800 py-2 text-sm font-semibold text-white hover:bg-zinc-700"
          >
            {t("common.retry")}
          </button>
        </div>
      ) : null}
    </aside>
  );
}
