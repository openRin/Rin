import { Database } from "bun:sqlite";
import { BUNDLED_MIGRATIONS } from "@openrin/db/migrations";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";

export function createJobDb() {
  const sqlite = new Database(":memory:");
  for (const migration of BUNDLED_MIGRATIONS) sqlite.exec(migration.sql);
  return createSqliteD1Mock(sqlite);
}
