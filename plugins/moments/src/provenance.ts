import type { TableProvenanceRule } from "@openrin/server/input-provenance";

export const MOMENT_RULE: TableProvenanceRule = {
  table: "moments",
  entityIdColumns: ["id"],
  entityTagPrefix: "moment",
  listTag: "moments:list",
  structural: true,
  listVisibleColumns: ["created_at"],
};
