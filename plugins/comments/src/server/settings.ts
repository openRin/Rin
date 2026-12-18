import { BLOG_SETTING_KEYS, type StoredCommentsConfig } from "@openrin/blog-core/contracts";
import { createJsonSettingsSection } from "@openrin/server/host-settings-sections";

export type { StoredCommentsConfig };

export const DEFAULT_COMMENTS_CONFIG: StoredCommentsConfig = {
  requireApproval: false,
  notifyOnReply: true,
  notifyOnApproval: true,
};

export function normalizeCommentsConfig(
  raw: Partial<StoredCommentsConfig> | Record<string, unknown> | null | undefined,
): StoredCommentsConfig {
  return {
    requireApproval: Boolean(raw?.requireApproval),
    notifyOnReply: raw?.notifyOnReply !== false,
    notifyOnApproval: raw?.notifyOnApproval !== false,
  };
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
