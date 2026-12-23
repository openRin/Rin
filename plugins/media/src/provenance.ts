import { getActiveReadTraceDeps, type TableProvenanceRule } from "@openrin/server/input-provenance";

export const MEDIA_RULES: TableProvenanceRule[] = [
  {
    table: "media_assets",
    entityIdColumns: ["id"],
    entityTagPrefix: "media",
    listTag: "media:catalog",
  },
  {
    table: "media_variants",
    entityIdColumns: ["asset_id"],
    entityTagPrefix: "media",
    listTag: "media:catalog",
  },
];

export function traceMediaLookup(session: unknown) {
  const deps = getActiveReadTraceDeps(session);
  const hadCatalog = deps?.has("media:catalog");
  return (rows: readonly { asset_id?: number | null }[]) => {
    if (!deps) return;
    if (!hadCatalog) deps.delete("media:catalog");
    for (const row of rows) if (row.asset_id) deps.add(`media:${row.asset_id}`);
  };
}
