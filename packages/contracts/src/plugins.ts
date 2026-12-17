import type { LocalizedMetaMap } from "./localized-meta.ts";
import * as v from "./validate.ts";

export const PLUGIN_ID_REGEX = /^[a-z0-9][a-z0-9-]{1,48}$/;

function isSafeRelativePluginPath(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || trimmed.startsWith("/") || trimmed.includes("\\")) return false;
  return !trimmed.split("/").some((seg) => seg === "..");
}

export const PluginRelativePathSchema = v.pipe(
  v.string(),
  v.trim(),
  v.minLength(1),
  v.check(isSafeRelativePluginPath, "Plugin path must be relative without '..'"),
);

export const PluginLocaleMetadataSchema = v.object({
  name: v.optional(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(80))),
  description: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(240))),
});

export const PluginServerCapabilitiesSchema = v.object({
  routes: v.optional(v.array(v.pipe(v.string(), v.trim(), v.minLength(1)))),
  publicReadRoutes: v.optional(v.array(v.pipe(v.string(), v.trim(), v.minLength(1)))),
  events: v.optional(v.array(v.pipe(v.string(), v.trim(), v.minLength(1)))),
  services: v.optional(v.array(v.pipe(v.string(), v.trim(), v.minLength(1)))),
});

export type PluginServerCapabilities = v.InferOutput<typeof PluginServerCapabilitiesSchema>;

export const RinPluginManifestSchema = v.object({
  manifestVersion: v.literal(2),
  id: v.pipe(
    v.string(),
    v.trim(),
    v.regex(PLUGIN_ID_REGEX, "Plugin id must be 2-49 lowercase alphanumeric/hyphen characters"),
  ),
  kind: v.picklist(["theme", "plugin"]),
  name: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(80)),
  description: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(240)), ""),
  version: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(32)), "0.1.0"),
  author: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(80)), "Community"),
  defaultEnabled: v.optional(v.boolean(), true),
  locked: v.optional(v.boolean(), false),
  i18n: v.optional(v.record(v.string(), PluginLocaleMetadataSchema)),
  serverCapabilities: v.optional(PluginServerCapabilitiesSchema),
  // Theme entries (kind === "theme")
  entry: v.optional(PluginRelativePathSchema),
  meta: v.optional(PluginRelativePathSchema),
  // Split runtime entries (kind === "plugin")
  server: v.optional(PluginRelativePathSchema),
  ssr: v.optional(PluginRelativePathSchema),
  admin: v.optional(PluginRelativePathSchema),
  configSchema: v.optional(PluginRelativePathSchema),
  islands: v.optional(
    v.record(v.pipe(v.string(), v.trim(), v.minLength(1)), PluginRelativePathSchema),
  ),
  migrations: v.optional(PluginRelativePathSchema),
  styles: v.optional(PluginRelativePathSchema),
});

export type RinPluginManifest = v.InferOutput<typeof RinPluginManifestSchema>;

export interface RinD1Result<T = Record<string, unknown>> {
  results?: T[];
  success?: boolean;
}

export interface RinD1PreparedStatement {
  bind(...values: unknown[]): RinD1PreparedStatement;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<RinD1Result<T>>;
  run(): Promise<RinD1Result<unknown>>;
}

export interface RinD1Database {
  prepare(query: string): RinD1PreparedStatement;
  batch<T = Record<string, unknown>>(
    statements: RinD1PreparedStatement[],
  ): Promise<RinD1Result<T>[]>;
}

export interface PluginRuntimeInfoDTO {
  id: string;
  kind?: "plugin" | "theme";
  name: string;
  description: string;
  i18n?: LocalizedMetaMap;
  version?: string;
  community: boolean;
  locked: boolean;
  enabled: boolean;
  state: "active" | "pending" | "disposing" | "disposed" | "failed" | "disabled";
  error?: string;
  providedServices: string[];
  requiredServices: string[];
  optionalServices: string[];
  ownedTables: string[];
  pendingMigrations: string[];
  configSchema: unknown[];
  config: Record<string, unknown>;
}

export interface PluginOrphanDataDTO {
  pluginId: string;
  tables: string[];
  kvCount: number;
  hasConfig: boolean;
  migrationCount: number;
}

export interface PluginPurgePreviewDTO {
  pluginId: string;
  tables: Array<{ name: string; rowCount: number }>;
  kvCount: number;
  hasConfig: boolean;
  migrationNames: string[];
}

export interface PluginPurgeResultDTO {
  ok: boolean;
  pluginId: string;
  droppedTables: string[];
  deletedKvRows: number;
  clearedConfig: boolean;
  clearedMigrations: number;
  cacheEpoch: number;
}

export const PluginConfigUpdateSchema = v.object({
  config: v.record(v.string(), v.unknown()),
});

export type PluginConfigUpdateInput = v.InferInput<typeof PluginConfigUpdateSchema>;

export interface PluginDeployAppDTO {
  id: number;
  slug: string;
  name: string;
  htmlUrl: string;
  installUrl: string;
  createdAt: string;
}

export interface PluginDeployRepoOptionDTO {
  fullName: string;
  defaultBranch: string;
}

export interface PluginDeployWorkflowOptionDTO {
  path: string;
  fileName: string;
  name: string;
}

export interface PluginDeployInstallationDTO {
  id: number;
  accountLogin: string;
  accountAvatarUrl?: string;
  repoFullName: string;
  defaultBranch: string;
  workflowFile: string;
  installedAt: string;
}

export interface PluginDeployRunDTO {
  id?: number;
  status?: string;
  conclusion?: string | null;
  htmlUrl?: string;
  triggeredAt: string;
  workflowFile: string;
  ref: string;
}

export interface PluginDeployStatusDTO {
  app: PluginDeployAppDTO | null;
  installation: PluginDeployInstallationDTO | null;
  plugins: string[];
  pluginsSyncError?: string | null;
  hasPendingChanges: boolean;
  lastDeploy: PluginDeployRunDTO | null;
  availableRepos?: PluginDeployRepoOptionDTO[];
  availableBranches?: string[];
  availableWorkflows?: PluginDeployWorkflowOptionDTO[];
}

export const CreateGitHubAppManifestSchema = v.object({
  appName: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(34))),
  org: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(64))),
});

export const SavePluginReposSchema = v.object({
  plugins: v.pipe(
    v.array(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(240))),
    v.maxLength(50),
  ),
});

export const SelectPluginTargetSchema = v.object({
  repoFullName: v.pipe(v.string(), v.trim(), v.regex(/^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/)),
  defaultBranch: v.optional(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(120))),
  workflowFile: v.optional(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(120))),
});

export type CreateGitHubAppManifestInput = v.InferInput<typeof CreateGitHubAppManifestSchema>;
export type SavePluginReposInput = v.InferInput<typeof SavePluginReposSchema>;
export type SelectPluginTargetInput = v.InferInput<typeof SelectPluginTargetSchema>;
