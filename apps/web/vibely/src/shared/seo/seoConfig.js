export const SITE_NAME = "MediaFlow";
export const DEFAULT_TITLE = "MediaFlow 短视频";
export const DEFAULT_DESCRIPTION = "MediaFlow 短视频与创作者工作台。";
export const DEFAULT_KEYWORDS = "MediaFlow,短视频,创作者工作台";
export const DEFAULT_OG_IMAGE = "/favicon.svg";
export const DEFAULT_OG_IMAGE_WIDTH = 512;
export const DEFAULT_OG_IMAGE_HEIGHT = 512;
export const DEFAULT_OG_IMAGE_ALT = "MediaFlow";

export function getSiteOrigin() {
  const configured = String(import.meta.env.VITE_PUBLIC_APP_URL ?? "")
    .trim()
    .replace(/\/$/, "");
  if (configured) return configured;
  if (typeof window !== "undefined" && window.location?.origin) {
    return window.location.origin;
  }
  return "";
}

export function absoluteUrl(pathOrUrl) {
  const raw = String(pathOrUrl ?? "").trim();
  if (!raw) return "";
  if (/^https?:\/\//i.test(raw)) return raw;
  const path = raw.startsWith("/") ? raw : `/${raw}`;
  return `${getSiteOrigin()}${path}`;
}

export function canonicalUrl(pathOrUrl) {
  const raw = String(pathOrUrl ?? "").trim();
  if (!raw && typeof window !== "undefined") {
    return absoluteUrl(`${window.location.pathname}${window.location.search}`);
  }
  return absoluteUrl(raw || "/");
}

export function cleanText(value, fallback = "") {
  return String(value ?? fallback)
    .replace(/\s+/g, " ")
    .trim();
}

export function truncateText(value, max = 160) {
  const text = cleanText(value);
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(0, max - 1)).trim()}…`;
}
