import type { TableProvenanceRule } from "@openrin/server/input-provenance";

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
