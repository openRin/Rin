import { SUPPORTED_LOCALES } from "@openrin/contracts/lite";
import { DIRECT_REFERER_KEY, INTERNAL_REFERER_KEY } from "./constants.ts";

const LOCALE_PREFIXES = new Set(SUPPORTED_LOCALES.map((loc) => loc.toLowerCase()));

export function normalizePagePath(rawPath: string | null | undefined): string {
  if (!rawPath) return "/";
  let path = rawPath.trim();
  if (!path) return "/";

  if (/^https?:\/\//i.test(path)) {
    try {
      path = new URL(path).pathname;
    } catch {
      return "/";
    }
  }

  const queryIdx = path.indexOf("?");
  if (queryIdx !== -1) path = path.slice(0, queryIdx);
  const hashIdx = path.indexOf("#");
  if (hashIdx !== -1) path = path.slice(0, hashIdx);

  if (!path.startsWith("/")) path = `/${path}`;
  path = path.replace(/\/{2,}/g, "/");

  const segments = path.split("/").filter(Boolean);
  const firstSegment = segments[0];
  if (firstSegment && LOCALE_PREFIXES.has(firstSegment.toLowerCase())) {
    segments.shift();
  }

  return `/${segments.join("/")}`.slice(0, 96);
}

/**
 * Strictly sanitizes a referer value for persistence and display:
 * - Only allows `http:`/`https:` URLs or normalized internal `/...` paths.
 * - Rejects `javascript:`, `data:`, `vbscript:`, etc.
 * - Strips credentials (`username`/`password`) and `#hash`.
 * - Converts same-origin URLs to internal paths and drops self-referers matching `currentPagePath`.
 */
export function sanitizeRefererUrl(
  rawReferer: string | null | undefined,
  siteOrigin?: string | null,
  currentPagePath?: string | null,
): string {
  if (!rawReferer) return "";
  const trimmed = rawReferer.trim();
  if (!trimmed) return "";

  const normalizedCurrent = currentPagePath ? normalizePagePath(currentPagePath) : null;

  if (trimmed.startsWith("/") && !trimmed.startsWith("//") && !trimmed.startsWith("/\\")) {
    const internalPath = normalizePagePath(trimmed);
    if (normalizedCurrent && internalPath === normalizedCurrent) return "";
    return internalPath.slice(0, 256);
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return "";
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return "";
  }

  parsed.username = "";
  parsed.password = "";
  parsed.search = "";
  parsed.hash = "";

  if (siteOrigin) {
    try {
      const originUrl = new URL(siteOrigin);
      if (parsed.origin.toLowerCase() === originUrl.origin.toLowerCase()) {
        const internalPath = normalizePagePath(parsed.pathname);
        if (normalizedCurrent && internalPath === normalizedCurrent) return "";
        return internalPath.slice(0, 256);
      }
    } catch {
      // Ignore malformed siteOrigin and treat as external URL
    }
  }

  const serialized = parsed.toString();
  if (serialized.length <= 256) return serialized;
  return parsed.origin.length <= 256 ? parsed.origin : "";
}

export function normalizeRefererKey(sanitizedReferer: string | null | undefined): string {
  if (!sanitizedReferer) return DIRECT_REFERER_KEY;
  const trimmed = sanitizedReferer.trim();
  if (!trimmed) return DIRECT_REFERER_KEY;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return INTERNAL_REFERER_KEY;

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return DIRECT_REFERER_KEY;
    }
    const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
    return host ? host.slice(0, 64) : DIRECT_REFERER_KEY;
  } catch {
    return DIRECT_REFERER_KEY;
  }
}
