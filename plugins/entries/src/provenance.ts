import { captureWrites } from "@openrin/blog-core";
import {
  findTablesForEntityTag,
  registerTableProvenance,
  type SettingProvenanceRule,
  type TableProvenanceRule,
  type WriteProvenanceTracker,
} from "@openrin/server/input-provenance";

export const ENTRIES_TABLE_PROVENANCE_RULES: readonly TableProvenanceRule[] = [
  {
    table: "entries",
    entityIdColumns: ["entry_id", "id"],
    entityTagPrefix: "entry",
    slugLookupRowIdColumns: ["entry_id", "id"],
    listTag: "entries:list",
    structuralColumns: [
      "slug",
      "status",
      "type",
      "listed",
      "published_at",
      "locale",
      "category_id",
    ],
    listVisibleColumns: [
      "slug",
      "status",
      "type",
      "listed",
      "published_at",
      "locale",
      "title",
      "summary",
      "pinned",
      "pinned_at",
      "cover_image",
      "cover_image_variants",
      "category_id",
      "password_hash",
      "sort_order",
    ],
    insertRequireColumn: "status",
    insertRequireValue: "published",
    structural: true,
    structuralTag: "entries",
  },
  {
    table: "entry_translations",
    entityIdColumns: ["entry_id"],
    entityTagPrefix: "entry",
    slugLookupRowIdColumns: ["entry_id", "id"],
    listTag: "entries:list",
    listVisibleColumns: ["title", "summary"],
  },
  {
    table: "entry_embeds",
    entityIdColumns: ["entry_id"],
    entityTagPrefix: "entry",
  },
];

export const ENTRIES_SETTING_PROVENANCE_RULES: readonly SettingProvenanceRule[] = [
  { key: "entries.config", structural: true },
];

export function ensureEntriesTableProvenance(): void {
  if (findTablesForEntityTag("entry:1").includes("entries")) return;
  for (const rule of ENTRIES_TABLE_PROVENANCE_RULES) {
    registerTableProvenance(rule);
  }
}

export function captureEntryWrites(tracker?: WriteProvenanceTracker) {
  const refine = captureWrites(tracker);
  return (affected: number[], visible: number[], listed: number[] = visible) => {
    const hidden = new Set(affected.map((id) => `entry:${id}`));
    for (const id of visible) {
      hidden.delete(`entry:${id}`);
      tracker?.mutatedTags.add(`entry:${id}`);
    }
    const hasVisible = visible.length > 0;
    const hasListed = listed.length > 0;
    const listTables = ["entry_translations", "entry_tags", "tags"];
    const allTables = ["entries", ...listTables];
    const lists = new Set([
      "entries:list",
      "tags:list",
      "entry_tags:list",
      ...allTables.map((t) => `table:${t}`),
    ]);
    refine(
      (tag) => hidden.has(tag) || (!hasListed && lists.has(tag)),
      !hasVisible ? allTables : !hasListed ? listTables : [],
    );
  };
}
