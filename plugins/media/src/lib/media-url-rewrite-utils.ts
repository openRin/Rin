import { encodeStorageKey, normalizeHttpUrl } from "@openrin/server/storage";

export interface MediaUrlRewriteOptions {
  targetHost: string;
  oldHosts: readonly string[];
  siteOrigin?: string;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function normalizeRewriteHosts(
  hosts: Iterable<string | null | undefined>,
  excludeHost = "",
): string[] {
  const excluded = normalizeHttpUrl(excludeHost);
  const out = new Set<string>();
  for (const raw of hosts) {
    if (!raw) continue;
    const normalized = normalizeHttpUrl(raw);
    if (!normalized || normalized === excluded) continue;
    out.add(normalized);
  }
  return [...out];
}

export function extractLegacyHostFromAssetUrl(
  url: string,
  key: string,
  targetHost: string,
): string | null {
  const trimmed = url.trim();
  if (!/^https?:\/\//i.test(trimmed)) return null;
  const encodedKey = encodeStorageKey(key);
  if (!encodedKey) return null;
  const suffix = `/${encodedKey}`;
  if (!trimmed.endsWith(suffix)) return null;
  const rawPrefix = trimmed.slice(0, trimmed.length - suffix.length);
  const normalizedPrefix = normalizeHttpUrl(rawPrefix);
  const normalizedTarget = normalizeHttpUrl(targetHost);
  if (!normalizedPrefix || normalizedPrefix === normalizedTarget) return null;
  return normalizedPrefix;
}

function buildSourcePrefixes(opts: MediaUrlRewriteOptions): string[] {
  const targetHost = normalizeHttpUrl(opts.targetHost);
  const siteOrigin = normalizeHttpUrl(opts.siteOrigin ?? "");
  const oldHosts = normalizeRewriteHosts(opts.oldHosts, targetHost);
  const prefixes = new Set<string>();

  if (targetHost) {
    if (siteOrigin) {
      prefixes.add(`${siteOrigin}/blob/`);
    }
    prefixes.add("/blob/");
    for (const host of oldHosts) {
      prefixes.add(`${host}/`);
    }
  } else {
    for (const host of oldHosts) {
      prefixes.add(`${host}/`);
    }
  }

  return [...prefixes].sort((a, b) => b.length - a.length);
}

function buildTargetPrefix(targetHost: string): string {
  const normalized = normalizeHttpUrl(targetHost);
  return normalized ? `${normalized}/` : "/blob/";
}

function isValidRewrittenRemainder(rest: string): boolean {
  if (!rest) return false;
  if (rest.startsWith("/") || /\s/.test(rest)) return false;
  const pathOnly = rest.split(/[?#]/)[0] ?? "";
  if (!pathOnly || pathOnly === "pending" || pathOnly === "*") return false;
  return true;
}

export function rewriteSingleMediaUrl(rawUrl: string, opts: MediaUrlRewriteOptions): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return rawUrl;
  const targetPrefix = buildTargetPrefix(opts.targetHost);
  const prefixes = buildSourcePrefixes(opts);
  if (prefixes.length === 0) return rawUrl;

  for (const prefix of prefixes) {
    if (!trimmed.startsWith(prefix)) continue;
    const rest = trimmed.slice(prefix.length);
    if (!isValidRewrittenRemainder(rest)) return rawUrl;
    const next = `${targetPrefix}${rest}`;
    return rawUrl === trimmed ? next : rawUrl.replace(trimmed, next);
  }
  return rawUrl;
}

const KNOWN_STORAGE_KEY_PATTERN =
  "(?:(?:uploads|variants|_variants|avatars|friends|imported)\\/[A-Za-z0-9._~!$+;=:@%/-]+|[A-Za-z0-9._~!$+;=:@%-]+(?:\\/[A-Za-z0-9._~!$+;=:@%-]+)*\\.[A-Za-z0-9]{1,12})(?:\\?[A-Za-z0-9._~:/?@!$&*+;=%-]*)?";

export function rewriteMediaUrlsInText(text: string, opts: MediaUrlRewriteOptions): string {
  if (!text) return text;
  const prefixes = buildSourcePrefixes(opts);
  if (prefixes.length === 0) return text;

  const targetPrefix = buildTargetPrefix(opts.targetHost);
  const prefixAlternation = prefixes.map(escapeRegExp).join("|");
  const regex = new RegExp(
    `(^|[\\s("'<,=])(${prefixAlternation})(${KNOWN_STORAGE_KEY_PATTERN})`,
    "g",
  );

  return text.replace(regex, (full, boundary: string, _prefix: string, rest: string) => {
    if (!isValidRewrittenRemainder(rest)) return full;
    return `${boundary}${targetPrefix}${rest}`;
  });
}

export function rewriteJsonValueMediaUrls(
  value: unknown,
  opts: MediaUrlRewriteOptions,
  mode: "single" | "text",
): unknown {
  if (typeof value === "string") {
    return mode === "single"
      ? rewriteSingleMediaUrl(value, opts)
      : rewriteMediaUrlsInText(value, opts);
  }
  if (Array.isArray(value)) {
    let changed = false;
    const next = value.map((item) => {
      const updated = rewriteJsonValueMediaUrls(item, opts, mode);
      if (updated !== item) changed = true;
      return updated;
    });
    return changed ? next : value;
  }
  if (value && typeof value === "object") {
    let changed = false;
    const record = value as Record<string, unknown>;
    const next: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(record)) {
      const updated = rewriteJsonValueMediaUrls(item, opts, mode);
      if (updated !== item) changed = true;
      next[key] = updated;
    }
    return changed ? next : value;
  }
  return value;
}
