import type { PluginMigration } from "@openrin/plugin-kernel/server";

export const SEARCH_MIGRATIONS: readonly PluginMigration[] = [
  {
    name: "0001_init_search.sql",
    ownedTables: ["entries_fts"],
    sql: `CREATE VIRTUAL TABLE IF NOT EXISTS entries_fts USING fts5(
  entry_id UNINDEXED,
  locale UNINDEXED,
  title,
  summary,
  plain_text,
  tokenize='unicode61'
);`,
  },
  {
    name: "0002_fts_rowid_align.sql",
    ownedTables: ["entries_fts"],
    sql: `DELETE FROM entries_fts;
INSERT INTO entries_fts (rowid, entry_id, locale, title, summary, plain_text)
SELECT t.id, t.entry_id, t.locale, t.title, t.summary, t.plain_text
FROM entry_translations t
INNER JOIN entries e ON e.id = t.entry_id
WHERE e.status = 'published';`,
  },
];

export default SEARCH_MIGRATIONS;
