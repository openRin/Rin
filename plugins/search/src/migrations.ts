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
];

export default SEARCH_MIGRATIONS;
