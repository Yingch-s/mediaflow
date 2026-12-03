import React, { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { createPortal } from "react-dom";
import {
  IoChevronBack,
  IoChevronForward,
  IoClose,
} from "react-icons/io5";
import { SUPPORTED_LANGUAGES } from "@/i18n/useLocale.js";

const ACCENT = "#00f2ea";
const BRAND_RED = "#fe2c55";
export const FEED_SUBTITLES_PREFS_KEY = "vibely_feed_subtitles_prefs";
export const FEED_SUBTITLES_PREFS_EVENT = "vibely-subtitles-prefs";
const STORAGE_KEY = FEED_SUBTITLES_PREFS_KEY;

/** Danh sách ngôn ngữ = locale Vibely đang ship. */
export const SUBTITLE_LANGUAGES = SUPPORTED_LANGUAGES.map(
  (lang) => lang.nativeLabel,
);

/** @deprecated alias — dùng SUBTITLE_LANGUAGES */
export const SUBTITLE_EXCLUDE_LANGUAGES = SUBTITLE_LANGUAGES;

const LANG_ALIASES = {
  বাংলা: "বাঙালি",
  ไทย: "ภาษาไทย",
  繁體中文: "中文 (繁體)",
  简体中文: "中文 (简体)",
  "中文（繁體）": "中文 (繁體)",
  "中文（简体）": "中文 (简体)",
};

function normalizeLang(name) {
  if (!name) return name;
  return LANG_ALIASES[name] || name;
}
export const DEFAULT_FEED_SUBTITLES_PREFS = {
  captionsEnabled: true,
  alwaysTranslate: false,
  translateTo: "Tiếng Việt",
  /** Ngôn ngữ không dịch (loại trừ). */
  excludeLanguages: [],
};

const DEFAULT_PREFS = DEFAULT_FEED_SUBTITLES_PREFS;

export function readFeedSubtitlesPrefs() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PREFS };
    const parsed = JSON.parse(raw);
    const translateTo = normalizeLang(parsed?.translateTo) || DEFAULT_PREFS.translateTo;
    const excludeLanguages = Array.isArray(parsed?.excludeLanguages)
      ? parsed.excludeLanguages.map(normalizeLang).filter(Boolean)
      : [];
    return {
      ...DEFAULT_PREFS,
      ...parsed,
      translateTo,
      excludeLanguages,
    };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

function readPrefs() {
  return readFeedSubtitlesPrefs();
}

export function writeFeedSubtitlesPrefs(prefs) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent(FEED_SUBTITLES_PREFS_EVENT, { detail: prefs }),
      );
    }
  } catch {
    /* ignore */
  }
}

function writePrefs(prefs) {
  writeFeedSubtitlesPrefs(prefs);
}

function CyanToggle({ checked, onChange, ariaLabel }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      className={`relative h-[26px] w-[46px] shrink-0 rounded-full transition-colors ${
        checked ? "bg-[#00f2ea]" : "bg-[#d4d4d8]"
      }`}
      onClick={() => onChange(!checked)}
    >
      <span
        className={`absolute top-[3px] left-[3px] h-5 w-5 rounded-full bg-white shadow transition-transform duration-200 ${
          checked ? "translate-x-[20px]" : "translate-x-0"
        }`}
      />
    </button>
  );
}

function RadioRow({ label, selected, onSelect }) {
  return (
    <button
      type="button"
      className="flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-3.5 text-left transition-colors hover:bg-zinc-100"
      onClick={onSelect}
    >
      <span className="min-w-0 flex-1 text-[15px] leading-snug text-[#161823]">
        {label}
      </span>
      <span
        className={`flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-full border-2 ${
          selected ? "border-transparent" : "border-zinc-300 bg-transparent"
        }`}
        style={
          selected
            ? { backgroundColor: BRAND_RED, borderColor: BRAND_RED }
            : undefined
        }
        aria-hidden
      >
        {selected ? (
          <span className="h-2 w-2 rounded-full bg-white" />
        ) : null}
      </span>
    </button>
  );
}

/** Tóm tắt ngôn ngữ loại trừ kiểu TikTok: "Tiếng Việt, Afrikaa…" */
function formatExcludeSummary(langs) {
  if (!langs?.length) return null;
  const joined = langs.join(", ");
  if (joined.length <= 18) return joined;
  return `${joined.slice(0, 17)}…`;
}

/**
 * Modal phụ đề kiểu TikTok — mở từ mục «Phụ đề» trong menu ⋯.
 * View: main | exclude (Không dịch) | translateTo (Dịch sang)
 */
export function FeedSubtitlesModal({ open, onClose }) {
  const { t } = useTranslation();
  const [prefs, setPrefs] = useState(DEFAULT_PREFS);
  /** 'main' | 'exclude' | 'translateTo' */
  const [view, setView] = useState("main");
  const [draftExclude, setDraftExclude] = useState([]);
  const [draftTranslateTo, setDraftTranslateTo] = useState("Tiếng Việt");

  useEffect(() => {
    if (!open) return;
    const next = readPrefs();
    setPrefs(next);
    setView("main");
    setDraftExclude([...(next.excludeLanguages || [])]);
    setDraftTranslateTo(next.translateTo || "Tiếng Việt");
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key !== "Escape") return;
      if (view !== "main") {
        setView("main");
        return;
      }
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose, view]);

  const patchPrefs = (patch) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch };
      writePrefs(next);
      return next;
    });
  };

  const excludeSummary = useMemo(
    () => formatExcludeSummary(prefs.excludeLanguages),
    [prefs.excludeLanguages],
  );

  /** Đã chọn lên đầu danh sách (giống TikTok «Không dịch»). */
  const excludeListOrdered = useMemo(() => {
    const selected = new Set(draftExclude);
    const top = draftExclude.filter((l) => SUBTITLE_LANGUAGES.includes(l));
    const rest = SUBTITLE_LANGUAGES.filter((l) => !selected.has(l));
    return [...top, ...rest];
  }, [draftExclude]);

  const toggleExcludeDraft = (lang) => {
    setDraftExclude((prev) =>
      prev.includes(lang) ? prev.filter((x) => x !== lang) : [...prev, lang],
    );
  };

  const confirmExclude = () => {
    patchPrefs({ excludeLanguages: draftExclude });
    setView("main");
  };

  const confirmTranslateTo = () => {
    patchPrefs({ translateTo: draftTranslateTo });
    setView("main");
  };

  if (!open || typeof document === "undefined") return null;

  const isPicker = view === "exclude" || view === "translateTo";
  const pickerTitle = view === "exclude" ? t('captions.doNotTranslate') : t('captions.translateTo');
  /** Không dịch: multi + đưa đã chọn lên đầu. Dịch sang: single, giữ thứ tự list. */
  const pickerLanguages =
    view === "exclude" ? excludeListOrdered : SUBTITLE_LANGUAGES;

  return createPortal(
    <div className="fixed inset-0 z-[220] flex items-center justify-center px-4">
      <button
        type="button"
        aria-label={t('captions.closeAria')}
        className="absolute inset-0 cursor-default bg-black/55"
        onClick={onClose}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={isPicker ? pickerTitle : t('captions.title')}
        className={`feed-subtitles-modal relative z-10 flex w-full flex-col overflow-hidden rounded-2xl bg-white text-[#161823] shadow-[0_16px_48px_rgba(0,0,0,0.28)] ${
          isPicker
            ? "max-h-[min(78vh,640px)] max-w-[420px]"
            : "max-w-[420px]"
        }`}
        onMouseDown={(e) => e.stopPropagation()}
      >
        {view === "main" ? (
          <>
            <div className="relative flex shrink-0 items-center justify-center px-4 pb-2 pt-4">
              <h2 className="text-[17px] font-semibold text-[#161823]">
                {t('captions.title')}
              </h2>
              <button
                type="button"
                aria-label={t('common.close')}
                className="absolute right-3 top-3 flex h-8 w-8 cursor-pointer items-center justify-center rounded-full bg-zinc-100 text-zinc-700 transition hover:bg-zinc-200"
                onClick={onClose}
              >
                <IoClose className="text-xl" aria-hidden />
              </button>
            </div>

            <div className="px-4 pb-5 pt-2">
              <div className="flex items-center justify-between gap-4 py-3.5">
                <span className="min-w-0 text-[15px] leading-snug text-[#161823]">
                  {t('captions.autoCaptions')}
                </span>
                <CyanToggle
                  checked={prefs.captionsEnabled}
                  onChange={(v) => patchPrefs({ captionsEnabled: v })}
                  ariaLabel={t('captions.autoCaptionsAria')}
                />
              </div>

              <div className="flex items-start justify-between gap-4 py-3.5">
                <div className="min-w-0 flex-1">
                  <p className="text-[15px] leading-snug text-[#161823]">
                    {t('captions.alwaysTranslate')}
                  </p>
                  <p className="mt-1 text-[13px] leading-snug text-zinc-500">
                    {t('captions.alwaysTranslateHint')}
                  </p>
                </div>
                <CyanToggle
                  checked={prefs.alwaysTranslate}
                  onChange={(v) => patchPrefs({ alwaysTranslate: v })}
                  ariaLabel={t('captions.alwaysTranslateAria')}
                />
              </div>

              <button
                type="button"
                className="flex w-full cursor-pointer items-center justify-between gap-3 py-3.5 text-left"
                onClick={() => {
                  setDraftExclude([...(prefs.excludeLanguages || [])]);
                  setView("exclude");
                }}
              >
                <span className="text-[15px] text-[#161823]">
                  {t('captions.doNotTranslate')}
                </span>
                <span
                  className={`flex min-w-0 max-w-[58%] shrink-0 cursor-pointer items-center gap-1 text-[15px] ${
                    excludeSummary ? "text-zinc-500" : ""
                  }`}
                  style={excludeSummary ? undefined : { color: ACCENT }}
                >
                  <span className="truncate">
                    {excludeSummary ?? t('captions.chooseLanguage')}
                  </span>
                  <IoChevronForward
                    className="h-4 w-4 shrink-0 text-zinc-400"
                    aria-hidden
                  />
                </span>
              </button>

              <button
                type="button"
                className="flex w-full cursor-pointer items-center justify-between gap-3 py-3.5 text-left"
                onClick={() => {
                  setDraftTranslateTo(prefs.translateTo || "Tiếng Việt");
                  setView("translateTo");
                }}
              >
                <span className="text-[15px] text-[#161823]">
                  {t('captions.translateTo')}
                </span>
                <span className="flex shrink-0 items-center gap-1 text-[15px] text-zinc-500">
                  {prefs.translateTo}
                  <IoChevronForward
                    className="h-4 w-4 text-zinc-400"
                    aria-hidden
                  />
                </span>
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="relative flex shrink-0 items-center px-2 pb-2 pt-3">
              <button
                type="button"
                aria-label={t('common.back')}
                className="flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[#161823] transition hover:bg-zinc-100"
                onClick={() => setView("main")}
              >
                <IoChevronBack className="h-5 w-5" aria-hidden />
              </button>
              <h2 className="min-w-0 flex-1 text-center text-[17px] font-semibold text-[#161823]">
                {pickerTitle}
              </h2>
              <button
                type="button"
                aria-label={t('common.close')}
                className="flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-full bg-zinc-100 text-zinc-700 transition hover:bg-zinc-200"
                onClick={onClose}
              >
                <IoClose className="text-xl" aria-hidden />
              </button>
            </div>

            <div className="scrollbar-none min-h-0 flex-1 overflow-y-auto overscroll-contain">
              <ul>
                {pickerLanguages.map((lang) => {
                  const selected =
                    view === "exclude"
                      ? draftExclude.includes(lang)
                      : draftTranslateTo === lang;
                  return (
                    <li key={lang}>
                      <RadioRow
                        label={lang}
                        selected={selected}
                        onSelect={() => {
                          if (view === "exclude") {
                            toggleExcludeDraft(lang);
                          } else {
                            setDraftTranslateTo(lang);
                          }
                        }}
                      />
                    </li>
                  );
                })}
              </ul>
            </div>

            <div className="shrink-0 border-t border-zinc-200 px-4 pb-4 pt-3">
              <button
                type="button"
                className="w-full cursor-pointer rounded-full bg-[#fe2c55] py-3 text-[16px] font-bold text-white transition hover:brightness-110"
                onClick={() => {
                  if (view === "exclude") confirmExclude();
                  else confirmTranslateTo();
                }}
              >
                {t('common.done')}
              </button>
            </div>
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}
