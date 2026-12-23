import type { SettingProvenanceRule, TableProvenanceRule } from "@openrin/server/input-provenance";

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
    structural: true,
    structuralTag: "entries",
  },
  {
    table: "entry_translations",
    entityIdColumns: ["entry_id"],
    entityTagPrefix: "entry",
    slugLookupRowIdColumns: ["entry_id", "id"],
    listTag: "entries:list",
    structuralColumns: ["slug", "status", "type", "listed", "published_at", "locale"],
    listVisibleColumns: ["title", "summary"],
    structural: true,
    structuralTag: "entries",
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
