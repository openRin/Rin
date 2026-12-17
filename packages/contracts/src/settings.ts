import type { FeatureManifest, ModuleStateMap } from "./features.ts";
import { type I18nSettings, I18nSettingsSchema } from "./locales.ts";
import { PLUGIN_ID_REGEX } from "./plugins.ts";
import type { ThemeMetadata, ThemeSettingValues } from "./themes.ts";
import * as v from "./validate.ts";

export interface AdminStorageConfig {
  s3Endpoint: string;
  s3Bucket: string;
  s3Region: string;
  s3AccessHost: string;
  s3AccessKeyId: string;
  s3ForcePathStyle: boolean;
  s3Folder: string;
  hasSecretKey: boolean;
  r2Bound: boolean;
  r2BindingName: string | null;
}

export interface AdminAiConfig {
  apiUrl: string;
  model: string;
  workersAiModel: string;
  prompt: string;
  hasApiKey: boolean;
  workersAiBound: boolean;
  workersAiBindingName: string | null;
}

export interface AdminWebhookConfig {
  url: string;
  hasSecret: boolean;
}

export interface AdminTurnstileConfig {
  enabled: boolean;
  siteKey: string;
  hasSecretKey: boolean;
}

export interface AdminSettingsResponse {
  siteName: string;
  siteDescription: string;
  siteAvatar: string;
  siteFavicon: string;
  siteFooter: string;
  pageSize: number;
  i18n: I18nSettings;
  activeThemeId: string;
  themeSettings: ThemeSettingValues;
  themes: ThemeMetadata[];
  modules: ModuleStateMap;
  moduleManifests?: FeatureManifest[];
  corsOrigins: string[];
  sections: Record<string, Record<string, unknown>>;
}

export const UpdateSiteSettingsSchema = v.object({
  siteName: v.optional(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(80))),
  siteDescription: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(240))),
  siteAvatar: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(512))),
  siteFavicon: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(512))),
  siteFooter: v.optional(v.pipe(v.string(), v.maxLength(10000))),
  pageSize: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(50))),
  i18n: v.optional(I18nSettingsSchema),
  corsOrigins: v.optional(v.array(v.pipe(v.string(), v.trim(), v.minLength(1)))),
  sections: v.optional(v.record(v.string(), v.record(v.string(), v.unknown()))),
});

export const UpdateModulesSchema = v.object({
  modules: v.record(v.pipe(v.string(), v.trim(), v.regex(PLUGIN_ID_REGEX)), v.boolean()),
});

export const UpdateThemeSchema = v.object({
  activeThemeId: v.pipe(v.string(), v.trim(), v.minLength(1)),
  themeSettings: v.optional(
    v.record(v.string(), v.union([v.string(), v.number(), v.boolean()])),
    {},
  ),
});

export type UpdateSiteSettingsInput = v.InferInput<typeof UpdateSiteSettingsSchema>;
export type UpdateModulesInput = v.InferInput<typeof UpdateModulesSchema>;
export type UpdateThemeInput = v.InferInput<typeof UpdateThemeSchema>;

export interface MigrationStatusDTO {
  applied: string[];
  pending: string[];
  total: number;
}

export interface ApplyMigrationsResponseDTO {
  applied: string[];
  alreadyApplied: string[];
  pending: string[];
}

export interface MirrorSyncJobDTO {
  status: "running" | "completed" | "failed";
  total: number;
  completed: number;
  written: number;
  deleted: number;
  purged: number;
  startedAt: string;
  updatedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  error?: string;
}

export interface MirrorStatusDTO {
  bound: boolean;
  bindingName: string | null;
  initialized: boolean;
  pageCount: number;
  epoch: number | null;
  siteOrigin: string | null;
  job?: MirrorSyncJobDTO | null;
  needsRebuild?: boolean;
  dirtyUpdatedAt?: string | null;
}

export interface MirrorSyncResponseDTO {
  ok: boolean;
  scope: string;
  written: number;
  deleted: number;
  purged: number;
  durationMs: number;
  skipped?: boolean;
  accepted?: boolean;
  background?: boolean;
  job?: MirrorSyncJobDTO | null;
}
