import { captureWrites } from "@openrin/blog-core";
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

export const COMMENT_IMAGES_TABLE_PROVENANCE: TableProvenanceRule = {
  table: "comment_images",
  ignore: true,
  privateFallback: true,
};

export const COMMENTS_SETTING_PROVENANCE_RULES: readonly SettingProvenanceRule[] = [
  { key: `${BLOG_SETTING_KEYS.COMMENTS_CONFIG}.requireApproval`, privateFallback: true },
  { key: `${BLOG_SETTING_KEYS.COMMENTS_CONFIG}.notifyOnReply`, privateFallback: true },
  { key: `${BLOG_SETTING_KEYS.COMMENTS_CONFIG}.notifyOnApproval`, privateFallback: true },
  { key: `${BLOG_SETTING_KEYS.COMMENTS_CONFIG}.cooldownSeconds`, privateFallback: true },
  { key: `${BLOG_SETTING_KEYS.COMMENTS_CONFIG}.imagesRequireApproval`, privateFallback: true },
];

export function captureCommentWrites(trace: Parameters<typeof captureWrites>[0]) {
  const suppress = captureWrites(trace);
  return (rows: readonly { entry_id?: number }[], publicIds: readonly number[]) => {
    const visible = new Set(publicIds);
    const hidden = rows.flatMap(({ entry_id }) =>
      entry_id && !visible.has(entry_id) ? [`comments:entry:${entry_id}`] : [],
    );
    // A detach or bulk UPDATE returning no rows otherwise emits the table fallback.
    const remove = new Set(["table:comments", "table:comment_images", ...hidden]);
    suppress((tag) => remove.has(tag));
    for (const id of visible) trace?.mutatedTags.add(`comments:entry:${id}`);
  };
}
