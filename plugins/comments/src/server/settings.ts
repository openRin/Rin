import { BLOG_SETTING_KEYS, type StoredCommentsConfig } from "@openrin/blog-core/contracts";
import { resolveRateLimiter } from "@openrin/server/bindings";
import { createJsonSettingsSection } from "@openrin/server/host-settings-sections";
import { DEFAULT_GRAVATAR_BASE_URL, normalizeGravatarBaseUrl } from "./gravatar.ts";

export type { StoredCommentsConfig };

export const DEFAULT_COMMENTS_COOLDOWN_SECONDS = 20;
const MAX_COMMENTS_COOLDOWN_SECONDS = 3600;
export const DEFAULT_COMMENT_IMAGE_MAX_COUNT = 2;
export const MIN_COMMENT_IMAGE_MAX_COUNT = 1;
export const MAX_COMMENT_IMAGE_MAX_COUNT = 4;
export const DEFAULT_COMMENT_IMAGE_MAX_SIZE_KB = 200;
export const MIN_COMMENT_IMAGE_MAX_SIZE_KB = 32;
export const MAX_COMMENT_IMAGE_MAX_SIZE_KB = 512;

export const DEFAULT_COMMENTS_CONFIG: StoredCommentsConfig = {
  requireApproval: false,
  notifyOnReply: true,
  notifyOnApproval: true,
  cooldownSeconds: DEFAULT_COMMENTS_COOLDOWN_SECONDS,
  gravatarEnabled: true,
  gravatarBaseUrl: DEFAULT_GRAVATAR_BASE_URL,
  imagesEnabled: false,
  imageMaxCount: DEFAULT_COMMENT_IMAGE_MAX_COUNT,
  imageMaxSizeKb: DEFAULT_COMMENT_IMAGE_MAX_SIZE_KB,
  imagesRequireApproval: true,
};

function normalizeClampedInt(raw: unknown, fallback: number, min: number, max: number): number {
  const num =
    typeof raw === "number"
      ? raw
      : typeof raw === "string" && raw.trim() !== ""
        ? Number(raw)
        : Number.NaN;
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(num)));
}

export function normalizeCommentsConfig(
  raw: Partial<StoredCommentsConfig> | Record<string, unknown> | null | undefined,
): StoredCommentsConfig {
  return {
    requireApproval: Boolean(raw?.requireApproval),
    notifyOnReply: raw?.notifyOnReply !== false,
    notifyOnApproval: raw?.notifyOnApproval !== false,
    cooldownSeconds: normalizeClampedInt(
      raw?.cooldownSeconds,
      DEFAULT_COMMENTS_COOLDOWN_SECONDS,
      0,
      MAX_COMMENTS_COOLDOWN_SECONDS,
    ),
    gravatarEnabled: raw?.gravatarEnabled !== false,
    gravatarBaseUrl: normalizeGravatarBaseUrl(raw?.gravatarBaseUrl),
    imagesEnabled: raw?.imagesEnabled === true,
    imageMaxCount: normalizeClampedInt(
      raw?.imageMaxCount,
      DEFAULT_COMMENT_IMAGE_MAX_COUNT,
      MIN_COMMENT_IMAGE_MAX_COUNT,
      MAX_COMMENT_IMAGE_MAX_COUNT,
    ),
    imageMaxSizeKb: normalizeClampedInt(
      raw?.imageMaxSizeKb,
      DEFAULT_COMMENT_IMAGE_MAX_SIZE_KB,
      MIN_COMMENT_IMAGE_MAX_SIZE_KB,
      MAX_COMMENT_IMAGE_MAX_SIZE_KB,
    ),
    imagesRequireApproval: raw?.imagesRequireApproval !== false,
  };
}

export function parseCommentsConfigJson(raw: string | undefined | null): StoredCommentsConfig {
  if (!raw) return DEFAULT_COMMENTS_CONFIG;
  try {
    return normalizeCommentsConfig(JSON.parse(raw) as Partial<StoredCommentsConfig>);
  } catch {
    return DEFAULT_COMMENTS_CONFIG;
  }
}

export const commentsSettingsSection = createJsonSettingsSection<StoredCommentsConfig>({
  id: "comments",
  key: BLOG_SETTING_KEYS.COMMENTS_CONFIG,
  defaults: DEFAULT_COMMENTS_CONFIG,
  toAdmin(stored, env) {
    const limiter = resolveRateLimiter(env);
    return {
      ...normalizeCommentsConfig(stored),
      rateLimiterBound: Boolean(limiter),
      rateLimiterBindingName: limiter?.bindingName ?? null,
    };
  },
  fromInput(input) {
    return normalizeCommentsConfig(input);
  },
});
