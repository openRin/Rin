import { BLOG_SETTING_KEYS } from "@openrin/blog-core/contracts";
import type { SettingProvenanceRule, TableProvenanceRule } from "@openrin/server/input-provenance";

export const FRIENDS_TABLE_PROVENANCE: TableProvenanceRule = {
  table: "friends",
  entityIdColumns: ["id"],
  entityTagPrefix: "friend",
  listTag: "friends:list",
  publicColumns: [
    "name",
    "description",
    "avatar_url",
    "site_url",
    "rss_url",
    "status",
    "health_status",
    "sort_order",
    "rank_key",
  ],
  listVisibleColumns: [
    "name",
    "description",
    "avatar_url",
    "site_url",
    "rss_url",
    "status",
    "health_status",
    "sort_order",
    "rank_key",
  ],
  insertRequireColumn: "status",
  insertRequireValue: "approved",
};

export const FRIENDS_SETTING_PROVENANCE_RULES: readonly SettingProvenanceRule[] = [
  { key: BLOG_SETTING_KEYS.FRIENDS_CONFIG, privateFallback: true },
  { keyPrefix: `${BLOG_SETTING_KEYS.FRIENDS_CONFIG}.`, privateFallback: true },
];
