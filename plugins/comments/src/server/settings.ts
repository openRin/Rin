import { BLOG_SETTING_KEYS, type StoredCommentsConfig } from "@openrin/blog-core/contracts";
import { createJsonSettingsSection } from "@openrin/server/host-settings-sections";
import { DEFAULT_GRAVATAR_BASE_URL, normalizeGravatarBaseUrl } from "./gravatar.ts";

export type { StoredCommentsConfig };

export const DEFAULT_COMMENTS_COOLDOWN_SECONDS = 20;
export const MAX_COMMENTS_COOLDOWN_SECONDS = 3600;

export const DEFAULT_COMMENTS_CONFIG: StoredCommentsConfig = {
  requireApproval: false,
  notifyOnReply: true,
  notifyOnApproval: true,
  cooldownSeconds: DEFAULT_COMMENTS_COOLDOWN_SECONDS,
  gravatarEnabled: true,
  gravatarBaseUrl: DEFAULT_GRAVATAR_BASE_URL,
};

function normalizeCooldownSeconds(raw: unknown): number {
  const num =
    typeof raw === "number"
      ? raw
      : typeof raw === "string" && raw.trim() !== ""
        ? Number(raw)
        : Number.NaN;
  if (!Number.isFinite(num)) return DEFAULT_COMMENTS_COOLDOWN_SECONDS;
  return Math.min(MAX_COMMENTS_COOLDOWN_SECONDS, Math.max(0, Math.floor(num)));
}

export function normalizeCommentsConfig(
  raw: Partial<StoredCommentsConfig> | Record<string, unknown> | null | undefined,
): StoredCommentsConfig {
  return {
    requireApproval: Boolean(raw?.requireApproval),
    notifyOnReply: raw?.notifyOnReply !== false,
    notifyOnApproval: raw?.notifyOnApproval !== false,
    cooldownSeconds: normalizeCooldownSeconds(raw?.cooldownSeconds),
    gravatarEnabled: raw?.gravatarEnabled !== false,
    gravatarBaseUrl: normalizeGravatarBaseUrl(raw?.gravatarBaseUrl),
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
  toAdmin(stored) {
    return { ...normalizeCommentsConfig(stored) };
  },
  fromInput(input) {
    return normalizeCommentsConfig(input);
  },
});
