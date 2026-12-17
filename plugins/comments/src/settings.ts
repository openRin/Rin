import { SETTING_KEYS } from "@openrin/core";
import { createJsonSettingsSection } from "@openrin/server/host-settings-sections";

export interface StoredCommentsConfig {
  requireApproval: boolean;
}

export const DEFAULT_COMMENTS_CONFIG: StoredCommentsConfig = {
  requireApproval: false,
};

export const commentsSettingsSection = createJsonSettingsSection<StoredCommentsConfig>({
  id: "comments",
  key: SETTING_KEYS.COMMENTS_CONFIG,
  defaults: DEFAULT_COMMENTS_CONFIG,
  fromInput(input) {
    return { requireApproval: Boolean(input.requireApproval) };
  },
});
