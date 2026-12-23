import { BLOG_SETTING_KEYS } from "@openrin/blog-core/contracts";
import type { SettingProvenanceRule, TableProvenanceRule } from "@openrin/server/input-provenance";

export const COMMENTS_TABLE_PROVENANCE: TableProvenanceRule = {
  table: "comments",
  entityIdColumns: ["entry_id"],
  entityTagPrefix: "comments:entry",
  publicColumns: [
    "status",
    "content",
    "guest_name",
    "guest_email",
    "guest_website",
    "created_at",
    "parent_id",
    "entry_id",
  ],
  insertRequireColumn: "status",
  insertRequireValue: "approved",
};

export const COMMENTS_SETTING_PROVENANCE_RULES: readonly SettingProvenanceRule[] = [
  { key: `${BLOG_SETTING_KEYS.COMMENTS_CONFIG}.requireApproval`, privateFallback: true },
  { key: `${BLOG_SETTING_KEYS.COMMENTS_CONFIG}.notifyOnReply`, privateFallback: true },
  { key: `${BLOG_SETTING_KEYS.COMMENTS_CONFIG}.notifyOnApproval`, privateFallback: true },
  { key: `${BLOG_SETTING_KEYS.COMMENTS_CONFIG}.cooldownSeconds`, privateFallback: true },
];
