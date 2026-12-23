import type { TableProvenanceRule } from "@openrin/server/input-provenance";

export const TAG_RULES: TableProvenanceRule[] = [
  {
    table: "tags",
    entityIdColumns: ["id"],
    entityTagPrefix: "tag",
    listTag: "tags:list",
    structural: true,
    structuralColumns: ["slug"],
    listVisibleColumns: ["name"],
  },
  {
    table: "entry_tags",
    entityIdColumns: ["entry_id"],
    entityTagPrefix: "entry",
    listTag: "entry_tags:list",
    structural: true,
    structuralColumns: ["entry_id", "tag_id"],
  },
];
