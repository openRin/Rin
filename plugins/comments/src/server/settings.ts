import { BLOG_SETTING_KEYS } from "@openrin/blog-core/contracts";
import { createJsonSettingsSection } from "@openrin/server/host-settings-sections";

export interface StoredCommentsConfig {
  requireApproval: boolean;
}

export const DEFAULT_COMMENTS_CONFIG: StoredCommentsConfig = {
  requireApproval: false,
};

export const commentsSettingsSection = createJsonSettingsSection<StoredCommentsConfig>({
  id: "comments",
  key: BLOG_SETTING_KEYS.COMMENTS_CONFIG,
  defaults: DEFAULT_COMMENTS_CONFIG,
  fromInput(input) {
    return { requireApproval: Boolean(input.requireApproval) };
  },
});
