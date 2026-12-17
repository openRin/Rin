export const R2_CACHE_POLICIES = [
  "no-cache",
  "revalidate",
  "public",
  "immutable",
  "no-store",
  "custom",
] as const;

export type R2CachePolicy = (typeof R2_CACHE_POLICIES)[number];

export interface R2ResourceCacheRule {
  policy: R2CachePolicy;
  maxAge?: number;
  sMaxAge?: number;
  staleWhileRevalidate?: number;
  customHeader?: string;
}

export interface R2CacheConfig {
  html: R2ResourceCacheRule;
  feeds: R2ResourceCacheRule;
  media: R2ResourceCacheRule;
}

export const DEFAULT_R2_CACHE_CONFIG: R2CacheConfig = {
  html: { policy: "no-cache" },
  feeds: { policy: "public", maxAge: 300, sMaxAge: 600 },
  media: { policy: "immutable", maxAge: 31536000 },
};

const MAX_CACHE_SECONDS = 31_536_000;

function sanitizeSeconds(raw: unknown, fallback?: number): number | undefined {
  if (raw === undefined || raw === null || raw === "") {
    return fallback;
  }
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(n) || n < 0) {
    return fallback;
  }
  return Math.min(MAX_CACHE_SECONDS, Math.floor(n));
}

function sanitizeCustomHeader(raw: unknown): string {
  if (typeof raw !== "string") return "";
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) {
      out += raw[i];
    }
  }
  return out.trim().slice(0, 200);
}

export function normalizeR2CacheRule(
  raw: unknown,
  fallback: R2ResourceCacheRule,
): R2ResourceCacheRule {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ...fallback };
  }
  const rec = raw as Record<string, unknown>;
  const policy = (R2_CACHE_POLICIES as readonly string[]).includes(String(rec.policy))
    ? (rec.policy as R2CachePolicy)
    : fallback.policy;
  const maxAge = sanitizeSeconds(rec.maxAge, fallback.maxAge);
  const sMaxAge = sanitizeSeconds(rec.sMaxAge, fallback.sMaxAge);
  const staleWhileRevalidate = sanitizeSeconds(
    rec.staleWhileRevalidate,
    fallback.staleWhileRevalidate,
  );
  const customHeader = sanitizeCustomHeader(rec.customHeader);
  return {
    policy,
    ...(maxAge !== undefined ? { maxAge } : {}),
    ...(sMaxAge !== undefined ? { sMaxAge } : {}),
    ...(staleWhileRevalidate !== undefined ? { staleWhileRevalidate } : {}),
    ...(customHeader ? { customHeader } : {}),
  };
}

export function normalizeR2CacheConfig(raw: unknown): R2CacheConfig {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {
      html: { ...DEFAULT_R2_CACHE_CONFIG.html },
      feeds: { ...DEFAULT_R2_CACHE_CONFIG.feeds },
      media: { ...DEFAULT_R2_CACHE_CONFIG.media },
    };
  }
  const rec = raw as Record<string, unknown>;
  return {
    html: normalizeR2CacheRule(rec.html, DEFAULT_R2_CACHE_CONFIG.html),
    feeds: normalizeR2CacheRule(rec.feeds, DEFAULT_R2_CACHE_CONFIG.feeds),
    media: normalizeR2CacheRule(rec.media, DEFAULT_R2_CACHE_CONFIG.media),
  };
}

export function buildR2CacheControl(rule: R2ResourceCacheRule, fallback: string): string {
  switch (rule.policy) {
    case "no-cache":
      return "no-cache";
    case "no-store":
      return "no-store";
    case "revalidate": {
      const parts = ["public", "no-cache"];
      if (rule.sMaxAge !== undefined) parts.push(`s-maxage=${rule.sMaxAge}`);
      if (rule.staleWhileRevalidate !== undefined) {
        parts.push(`stale-while-revalidate=${rule.staleWhileRevalidate}`);
      }
      return parts.join(", ");
    }
    case "public": {
      const parts = ["public"];
      if (rule.maxAge !== undefined) parts.push(`max-age=${rule.maxAge}`);
      if (rule.sMaxAge !== undefined) parts.push(`s-maxage=${rule.sMaxAge}`);
      if (rule.staleWhileRevalidate !== undefined) {
        parts.push(`stale-while-revalidate=${rule.staleWhileRevalidate}`);
      }
      return parts.length > 1 ? parts.join(", ") : fallback;
    }
    case "immutable":
      return `public, max-age=${rule.maxAge ?? MAX_CACHE_SECONDS}, immutable`;
    case "custom": {
      const clean = sanitizeCustomHeader(rule.customHeader);
      return clean || fallback;
    }
  }
}
