import type { TableProvenanceRule } from "@openrin/server/input-provenance";

export const CATEGORY_RULE: TableProvenanceRule = {
  table: "categories",
  entityIdColumns: ["id"],
  entityTagPrefix: "category",
  listTag: "categories:list",
  structural: true,
  structuralColumns: ["slug", "parent_id"],
  listVisibleColumns: ["name", "description", "sort_order"],
};
