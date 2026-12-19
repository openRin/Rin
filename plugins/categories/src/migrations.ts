import type { PluginMigration } from "@openrin/plugin-kernel/server";
import { INIT_CATEGORIES_MIGRATION } from "./migrations/0001_init_categories.ts";
import { CATEGORY_PERF_INDEXES_MIGRATION } from "./migrations/0002_category_perf_indexes.ts";

export const CATEGORIES_MIGRATIONS: readonly PluginMigration[] = [
  INIT_CATEGORIES_MIGRATION,
  CATEGORY_PERF_INDEXES_MIGRATION,
];

export default CATEGORIES_MIGRATIONS;
