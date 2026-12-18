import type { PluginMigration } from "@openrin/plugin-kernel/server";
import { INIT_CATEGORIES_MIGRATION } from "./migrations/0001_init_categories.ts";

export const CATEGORIES_MIGRATIONS: readonly PluginMigration[] = [INIT_CATEGORIES_MIGRATION];

export default CATEGORIES_MIGRATIONS;
