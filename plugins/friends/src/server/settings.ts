import { BLOG_SETTING_KEYS } from "@openrin/blog-core/contracts";
import type { AdminSettingsSection } from "@openrin/plugin-kernel/server";
import { AppError } from "@openrin/server/errors";
import { safeJsonParse } from "@openrin/server/utils";

export interface StoredFriendsConfig {
  autoAccept: boolean;
}

export interface StoredFriendsNotice {
  noticeMd: string;
  noticeHtml: string;
}

export const DEFAULT_FRIENDS_CONFIG: StoredFriendsConfig = {
  autoAccept: false,
};

export const DEFAULT_FRIENDS_NOTICE: StoredFriendsNotice = {
  noticeMd: "",
  noticeHtml: "",
};

export const friendsSettingsSection: AdminSettingsSection = {
  id: "friends",
  resolveCacheScope(changedInput) {
    return Object.hasOwn(changedInput, "noticeMd") ? "friends" : "none";
  },
  read({ byKey }) {
    const cfg = safeJsonParse<StoredFriendsConfig>(
      byKey.get(BLOG_SETTING_KEYS.FRIENDS_CONFIG),
      DEFAULT_FRIENDS_CONFIG,
    );
    const notice = safeJsonParse<StoredFriendsNotice>(
      byKey.get(BLOG_SETTING_KEYS.FRIENDS_NOTICE),
      DEFAULT_FRIENDS_NOTICE,
    );
    return {
      autoAccept: cfg.autoAccept,
      noticeMd: notice.noticeMd ?? "",
    };
  },
  async write({ input, updates }) {
    if (input.autoAccept !== undefined) {
      updates.push({
        key: BLOG_SETTING_KEYS.FRIENDS_CONFIG,
        value: { autoAccept: Boolean(input.autoAccept) },
        isPublic: false,
      });
    }
    if (input.noticeMd !== undefined) {
      if (typeof input.noticeMd !== "string" || input.noticeMd.length > 10000) {
        throw new AppError("VALIDATION_ERROR", 400, "settings.invalidPayload");
      }
      const noticeMd = input.noticeMd;
      let noticeHtml = "";
      if (noticeMd.trim()) {
        const { renderMarkdownEdgeFallback } = await import("@openrin/markdown/edge");
        noticeHtml = (await renderMarkdownEdgeFallback(noticeMd)).renderedHtml;
      }
      updates.push({
        key: BLOG_SETTING_KEYS.FRIENDS_NOTICE,
        value: { noticeMd, noticeHtml },
        isPublic: true,
      });
    }
  },
};
