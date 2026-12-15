import * as v from "valibot";
import { FEATURE_IDS, type ModuleStateMap } from "./features.ts";
import { type I18nSettings, I18nSettingsSchema } from "./locales.ts";
import type { ThemeMetadata, ThemeSettingValues } from "./themes.ts";

export interface AdminOAuthGitHubConfig {
  enabled: boolean;
  clientId: string;
  hasClientSecret: boolean;
}

export interface AdminStorageConfig {
  s3Endpoint: string;
  s3Bucket: string;
  s3Region: string;
  s3AccessHost: string;
  s3AccessKeyId: string;
  s3ForcePathStyle: boolean;
  hasSecretKey: boolean;
}

export interface AdminAiConfig {
  apiUrl: string;
  model: string;
  prompt: string;
  hasApiKey: boolean;
}

export interface AdminWebhookConfig {
  url: string;
  hasSecret: boolean;
}

export interface AdminSettingsResponse {
  siteName: string;
  siteDescription: string;
  siteAvatar: string;
  pageSize: number;
  i18n: I18nSettings;
  activeThemeId: string;
  themeSettings: ThemeSettingValues;
  themes: ThemeMetadata[];
  modules: ModuleStateMap;
  corsOrigins: string[];
  oauth: {
    github: AdminOAuthGitHubConfig;
  };
  storage: AdminStorageConfig;
  ai: AdminAiConfig;
  webhook: AdminWebhookConfig;
  comments: {
    requireApproval: boolean;
  };
  friends: {
    autoAccept: boolean;
  };
}

export const UpdateSiteSettingsSchema = v.object({
  siteName: v.optional(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(80))),
  siteDescription: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(240))),
  siteAvatar: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(512))),
  pageSize: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(50))),
  i18n: v.optional(I18nSettingsSchema),
  corsOrigins: v.optional(v.array(v.pipe(v.string(), v.trim(), v.minLength(1)))),
  oauth: v.optional(
    v.object({
      github: v.optional(
        v.object({
          enabled: v.boolean(),
          clientId: v.pipe(v.string(), v.trim()),
          clientSecret: v.optional(v.string()),
        }),
      ),
    }),
  ),
  storage: v.optional(
    v.object({
      s3Endpoint: v.pipe(v.string(), v.trim()),
      s3Bucket: v.pipe(v.string(), v.trim()),
      s3Region: v.pipe(v.string(), v.trim()),
      s3AccessHost: v.pipe(v.string(), v.trim()),
      s3AccessKeyId: v.pipe(v.string(), v.trim()),
      s3ForcePathStyle: v.optional(v.boolean(), false),
      s3SecretAccessKey: v.optional(v.string()),
    }),
  ),
  ai: v.optional(
    v.object({
      apiUrl: v.pipe(v.string(), v.trim()),
      model: v.pipe(v.string(), v.trim()),
      prompt: v.string(),
      apiKey: v.optional(v.string()),
    }),
  ),
  webhook: v.optional(
    v.object({
      url: v.pipe(v.string(), v.trim()),
      secret: v.optional(v.string()),
    }),
  ),
  comments: v.optional(
    v.object({
      requireApproval: v.boolean(),
    }),
  ),
  friends: v.optional(
    v.object({
      autoAccept: v.boolean(),
    }),
  ),
});

export const UpdateModulesSchema = v.object({
  modules: v.record(v.picklist(FEATURE_IDS), v.boolean()),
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
