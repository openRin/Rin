import {
  type AdminSettingsResponse,
  BUILTIN_FEATURE_MANIFESTS,
  type FeatureManifest,
  type InferOutput,
  type ThemeMetadata,
  UpdateModulesSchema,
  UpdateSiteSettingsSchema,
  UpdateThemeSchema,
} from "@openrin/contracts";
import {
  parseSiteSettingsRows,
  readSetting,
  resolveModuleStates,
  SETTING_KEYS,
  type SiteSettingBatchEntry,
  upsertSiteSettingsWithEpochBump,
} from "@openrin/core";
import { renderMarkdownEdgeFallback } from "@openrin/markdown/edge";
import { resolveThemeSettings } from "@openrin/theme-sdk";
import { resolveR2Bucket, resolveWorkersAi } from "../cf-bindings.ts";
import type { ServerEnv } from "../env.ts";
import { AppError, validateJson } from "../errors.ts";
import { requirePermission } from "../middleware/auth.ts";
import { invalidateCorsOriginsCache } from "../middleware/cors.ts";
import { invalidateFeatureStatesCache } from "../middleware/feature.ts";
import { Router } from "../router.ts";
import type { StoredTurnstilePublic } from "../turnstile.ts";
import type { StoredGitHubOAuthConfig } from "./oauth.ts";

export interface StoredStorageConfig {
  s3Endpoint: string;
  s3Bucket: string;
  s3Region: string;
  s3AccessHost: string;
  s3AccessKeyId: string;
  s3ForcePathStyle: boolean;
  s3Folder?: string;
  s3SecretAccessKey: string;
}

export interface StoredAiConfig {
  apiUrl: string;
  model: string;
  prompt: string;
  apiKey: string;
}

export interface StoredWebhookConfig {
  url: string;
  secret: string;
}

export interface StoredCommentsConfig {
  requireApproval: boolean;
}

export interface StoredFriendsConfig {
  autoAccept: boolean;
}

export interface StoredFriendsNotice {
  noticeMd: string;
  noticeHtml: string;
}

export interface StoredSiteFooter {
  footerMd: string;
  footerHtml: string;
}

const DEFAULT_OAUTH_GITHUB: StoredGitHubOAuthConfig = {
  enabled: false,
  clientId: "",
  clientSecret: "",
};

const DEFAULT_STORAGE_S3: StoredStorageConfig = {
  s3Endpoint: "",
  s3Bucket: "",
  s3Region: "auto",
  s3AccessHost: "",
  s3AccessKeyId: "",
  s3ForcePathStyle: false,
  s3Folder: "",
  s3SecretAccessKey: "",
};

const DEFAULT_AI_CONFIG: StoredAiConfig = {
  apiUrl: "https://api.openai.com/v1",
  model: "gpt-4o-mini",
  prompt: "Summarize the following article concisely in the same language.",
  apiKey: "",
};

const DEFAULT_WEBHOOK_CONFIG: StoredWebhookConfig = {
  url: "",
  secret: "",
};

const DEFAULT_COMMENTS_CONFIG: StoredCommentsConfig = {
  requireApproval: false,
};

const DEFAULT_FRIENDS_CONFIG: StoredFriendsConfig = {
  autoAccept: false,
};

const DEFAULT_FRIENDS_NOTICE: StoredFriendsNotice = {
  noticeMd: "",
  noticeHtml: "",
};

const DEFAULT_SITE_FOOTER: StoredSiteFooter = {
  footerMd: "",
  footerHtml: "",
};

function safeJsonParse<T>(raw: string | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function validateOriginUrl(raw: string): string {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error("Invalid protocol");
    }
    return parsed.origin;
  } catch {
    throw new AppError("VALIDATION_ERROR", 400, "settings.invalidCorsOrigin", {
      params: { origin: raw },
    });
  }
}

interface RawSettingRow {
  key: string;
  value_json: string;
  is_public?: number;
}

export function createAdminSettingsRoutes(
  themes: readonly ThemeMetadata[] = [],
  moduleManifests: readonly FeatureManifest[] = BUILTIN_FEATURE_MANIFESTS,
) {
  const app = new Router<ServerEnv>();
  const extraManifests = moduleManifests.filter((m) => m.community);
  const knownModuleIds = new Set(moduleManifests.map((m) => m.id));
  const bundleSig = `${themes.map((t) => `${t.id}@${t.version}`).join(",")}|${moduleManifests.map((m) => m.id).join(",")}`;

  app.get("/settings", requirePermission("site:manage"), async (c) => {
    const rawDb = c.get("rawDb");
    const timing = c.get("timing");

    const rows = await timing.time("settings_read", async () => {
      const res = await rawDb
        .prepare("SELECT key, value_json, is_public FROM site_settings")
        .all<RawSettingRow>();
      return res.results ?? [];
    });

    const publicRows: Array<{ key: string; valueJson: string }> = [];
    const byKey = new Map<string, string>();
    for (const row of rows) {
      byKey.set(row.key, row.value_json);
      if (row.is_public) {
        publicRows.push({ key: row.key, valueJson: row.value_json });
      }
    }

    const site = parseSiteSettingsRows(publicRows);
    const r2 = resolveR2Bucket(c.env);
    const workersAi = resolveWorkersAi(c.env);
    const etag = `W/"admin-settings-e${site.cacheEpoch}-${r2?.bindingName ?? "none"}-${workersAi?.bindingName ?? "none"}-${bundleSig}"`;
    c.header("ETag", etag);
    c.header("Cache-Control", "private, no-cache");
    if (c.req.header("If-None-Match") === etag) {
      return c.body(null, 304);
    }

    const corsOrigins = safeJsonParse<string[]>(byKey.get(SETTING_KEYS.ADMIN_CORS_ORIGINS), []);
    const oauthGithub = safeJsonParse<StoredGitHubOAuthConfig>(
      byKey.get(SETTING_KEYS.OAUTH_GITHUB),
      DEFAULT_OAUTH_GITHUB,
    );
    const storage = safeJsonParse<StoredStorageConfig>(
      byKey.get(SETTING_KEYS.STORAGE_S3),
      DEFAULT_STORAGE_S3,
    );
    const ai = safeJsonParse<StoredAiConfig>(byKey.get(SETTING_KEYS.AI_CONFIG), DEFAULT_AI_CONFIG);
    const webhook = safeJsonParse<StoredWebhookConfig>(
      byKey.get(SETTING_KEYS.WEBHOOK_CONFIG),
      DEFAULT_WEBHOOK_CONFIG,
    );
    const commentsCfg = safeJsonParse<StoredCommentsConfig>(
      byKey.get(SETTING_KEYS.COMMENTS_CONFIG),
      DEFAULT_COMMENTS_CONFIG,
    );
    const friendsCfg = safeJsonParse<StoredFriendsConfig>(
      byKey.get(SETTING_KEYS.FRIENDS_CONFIG),
      DEFAULT_FRIENDS_CONFIG,
    );
    const friendsNotice = safeJsonParse<StoredFriendsNotice>(
      byKey.get(SETTING_KEYS.FRIENDS_NOTICE),
      DEFAULT_FRIENDS_NOTICE,
    );
    const siteFooter = safeJsonParse<StoredSiteFooter>(
      byKey.get(SETTING_KEYS.SITE_FOOTER),
      DEFAULT_SITE_FOOTER,
    );
    const turnstilePub = safeJsonParse<StoredTurnstilePublic>(
      byKey.get(SETTING_KEYS.TURNSTILE_PUBLIC),
      { enabled: false, siteKey: "" },
    );
    const turnstileSecret = safeJsonParse<string>(byKey.get(SETTING_KEYS.TURNSTILE_SECRET), "");

    const activeTheme = themes.find((t) => t.id === site.activeThemeId) ?? themes[0];
    const resolvedThemeSettings = activeTheme
      ? resolveThemeSettings(activeTheme.settingsSchema, site.themeSettings)
      : site.themeSettings;

    const payload: AdminSettingsResponse = {
      siteName: site.siteName,
      siteDescription: site.siteDescription,
      siteAvatar: site.siteAvatar,
      siteFavicon: site.siteFavicon ?? "",
      siteFooter: siteFooter.footerMd ?? "",
      pageSize: site.pageSize,
      i18n: site.i18n,
      activeThemeId: site.activeThemeId,
      themeSettings: resolvedThemeSettings,
      themes: [...themes],
      modules: resolveModuleStates(site.modules, extraManifests),
      moduleManifests: [...moduleManifests],
      corsOrigins,
      oauth: {
        github: {
          enabled: oauthGithub.enabled,
          clientId: oauthGithub.clientId,
          hasClientSecret: Boolean(oauthGithub.clientSecret),
        },
      },
      storage: {
        s3Endpoint: storage.s3Endpoint,
        s3Bucket: storage.s3Bucket,
        s3Region: storage.s3Region,
        s3AccessHost: storage.s3AccessHost,
        s3AccessKeyId: storage.s3AccessKeyId,
        s3ForcePathStyle: storage.s3ForcePathStyle,
        s3Folder: storage.s3Folder ?? "",
        hasSecretKey: Boolean(storage.s3SecretAccessKey),
        r2Bound: Boolean(r2),
        r2BindingName: r2?.bindingName ?? null,
      },
      ai: {
        apiUrl: ai.apiUrl,
        model: ai.model,
        prompt: ai.prompt,
        hasApiKey: Boolean(ai.apiKey),
        workersAiBound: Boolean(workersAi),
        workersAiBindingName: workersAi?.bindingName ?? null,
      },
      webhook: {
        url: webhook.url,
        hasSecret: Boolean(webhook.secret),
      },
      comments: commentsCfg,
      friends: {
        autoAccept: friendsCfg.autoAccept,
        noticeMd: friendsNotice.noticeMd ?? "",
      },
      turnstile: {
        enabled: Boolean(turnstilePub.enabled),
        siteKey: turnstilePub.siteKey ?? "",
        hasSecretKey: Boolean(turnstileSecret),
      },
    };

    return c.json(payload);
  });

  app.patch(
    "/settings",
    requirePermission("site:manage"),
    validateJson(UpdateSiteSettingsSchema, "settings.invalidPayload"),
    async (c) => {
      const rawDb = c.get("rawDb");
      const timing = c.get("timing");
      const input = c.req.valid<InferOutput<typeof UpdateSiteSettingsSchema>>("json");

      const keysToRead: string[] = [];
      if (input.oauth?.github && !input.oauth.github.clientSecret?.trim()) {
        keysToRead.push(SETTING_KEYS.OAUTH_GITHUB);
      }
      if (input.storage && !input.storage.s3SecretAccessKey?.trim()) {
        keysToRead.push(SETTING_KEYS.STORAGE_S3);
      }
      if (input.ai && !input.ai.apiKey?.trim()) {
        keysToRead.push(SETTING_KEYS.AI_CONFIG);
      }
      if (input.webhook && !input.webhook.secret?.trim()) {
        keysToRead.push(SETTING_KEYS.WEBHOOK_CONFIG);
      }

      const existingMap = new Map<string, string>();
      if (keysToRead.length > 0) {
        const rows = await timing.time("settings_read", async () => {
          const placeholders = keysToRead.map(() => "?").join(", ");
          const res = await rawDb
            .prepare(`SELECT key, value_json FROM site_settings WHERE key IN (${placeholders})`)
            .bind(...keysToRead)
            .all<RawSettingRow>();
          return res.results ?? [];
        });
        for (const row of rows) {
          existingMap.set(row.key, row.value_json);
        }
      }

      const updates: SiteSettingBatchEntry[] = [];

      if (input.siteName !== undefined) {
        updates.push({ key: SETTING_KEYS.SITE_NAME, value: input.siteName, isPublic: true });
      }
      if (input.siteDescription !== undefined) {
        updates.push({
          key: SETTING_KEYS.SITE_DESCRIPTION,
          value: input.siteDescription,
          isPublic: true,
        });
      }
      if (input.siteAvatar !== undefined) {
        updates.push({ key: SETTING_KEYS.SITE_AVATAR, value: input.siteAvatar, isPublic: true });
      }
      if (input.siteFavicon !== undefined) {
        updates.push({ key: SETTING_KEYS.SITE_FAVICON, value: input.siteFavicon, isPublic: true });
      }
      if (input.siteFooter !== undefined) {
        const footerMd = input.siteFooter;
        const footerHtml = footerMd.trim() ? renderMarkdownEdgeFallback(footerMd).renderedHtml : "";
        updates.push({
          key: SETTING_KEYS.SITE_FOOTER,
          value: { footerMd, footerHtml },
          isPublic: true,
        });
      }
      if (input.pageSize !== undefined) {
        updates.push({ key: SETTING_KEYS.SITE_PAGE_SIZE, value: input.pageSize, isPublic: true });
      }
      if (input.i18n !== undefined) {
        const enabled = input.i18n.enabledLocales.includes(input.i18n.defaultLocale)
          ? input.i18n.enabledLocales
          : [input.i18n.defaultLocale, ...input.i18n.enabledLocales];
        updates.push({
          key: SETTING_KEYS.I18N_CONFIG,
          value: { ...input.i18n, enabledLocales: enabled },
          isPublic: true,
        });
      }
      if (input.corsOrigins !== undefined) {
        const normalized = [...new Set(input.corsOrigins.map(validateOriginUrl))];
        updates.push({ key: SETTING_KEYS.ADMIN_CORS_ORIGINS, value: normalized, isPublic: false });
      }

      if (input.oauth?.github) {
        const prev = safeJsonParse<StoredGitHubOAuthConfig>(
          existingMap.get(SETTING_KEYS.OAUTH_GITHUB),
          DEFAULT_OAUTH_GITHUB,
        );
        const nextSecret = input.oauth.github.clientSecret?.trim() || prev.clientSecret;
        updates.push({
          key: SETTING_KEYS.OAUTH_GITHUB,
          value: {
            enabled: input.oauth.github.enabled,
            clientId: input.oauth.github.clientId,
            clientSecret: nextSecret,
          },
          isPublic: false,
        });
      }

      if (input.storage) {
        const prev = safeJsonParse<StoredStorageConfig>(
          existingMap.get(SETTING_KEYS.STORAGE_S3),
          DEFAULT_STORAGE_S3,
        );
        const nextSecret = input.storage.s3SecretAccessKey?.trim() || prev.s3SecretAccessKey;
        updates.push({
          key: SETTING_KEYS.STORAGE_S3,
          value: {
            s3Endpoint: input.storage.s3Endpoint,
            s3Bucket: input.storage.s3Bucket,
            s3Region: input.storage.s3Region,
            s3AccessHost: input.storage.s3AccessHost,
            s3AccessKeyId: input.storage.s3AccessKeyId,
            s3ForcePathStyle: Boolean(input.storage.s3ForcePathStyle),
            s3Folder: input.storage.s3Folder ?? "",
            s3SecretAccessKey: nextSecret,
          },
          isPublic: false,
        });
      }

      if (input.ai) {
        const prev = safeJsonParse<StoredAiConfig>(
          existingMap.get(SETTING_KEYS.AI_CONFIG),
          DEFAULT_AI_CONFIG,
        );
        const nextKey = input.ai.apiKey?.trim() || prev.apiKey;
        updates.push({
          key: SETTING_KEYS.AI_CONFIG,
          value: {
            apiUrl: input.ai.apiUrl,
            model: input.ai.model,
            prompt: input.ai.prompt,
            apiKey: nextKey,
          },
          isPublic: false,
        });
      }

      if (input.webhook) {
        const prev = safeJsonParse<StoredWebhookConfig>(
          existingMap.get(SETTING_KEYS.WEBHOOK_CONFIG),
          DEFAULT_WEBHOOK_CONFIG,
        );
        const nextSecret = input.webhook.secret?.trim() || prev.secret;
        updates.push({
          key: SETTING_KEYS.WEBHOOK_CONFIG,
          value: { url: input.webhook.url, secret: nextSecret },
          isPublic: false,
        });
      }

      if (input.comments) {
        updates.push({ key: SETTING_KEYS.COMMENTS_CONFIG, value: input.comments, isPublic: false });
      }

      if (input.friends) {
        if (input.friends.autoAccept !== undefined) {
          updates.push({
            key: SETTING_KEYS.FRIENDS_CONFIG,
            value: { autoAccept: input.friends.autoAccept },
            isPublic: false,
          });
        }
        if (input.friends.noticeMd !== undefined) {
          const noticeMd = input.friends.noticeMd;
          const noticeHtml = noticeMd.trim()
            ? renderMarkdownEdgeFallback(noticeMd).renderedHtml
            : "";
          updates.push({
            key: SETTING_KEYS.FRIENDS_NOTICE,
            value: { noticeMd, noticeHtml },
            isPublic: true,
          });
        }
      }

      if (input.turnstile) {
        updates.push({
          key: SETTING_KEYS.TURNSTILE_PUBLIC,
          value: { enabled: input.turnstile.enabled, siteKey: input.turnstile.siteKey },
          isPublic: true,
        });
        const nextTurnstileSecret = input.turnstile.secretKey?.trim();
        if (nextTurnstileSecret) {
          updates.push({
            key: SETTING_KEYS.TURNSTILE_SECRET,
            value: nextTurnstileSecret,
            isPublic: false,
          });
        }
      }

      const cacheEpoch = await timing.time(
        "settings_write",
        () => upsertSiteSettingsWithEpochBump(rawDb, updates),
        `${updates.length} keys`,
      );

      if (input.corsOrigins !== undefined) {
        invalidateCorsOriginsCache();
      }

      return c.json({ ok: true, cacheEpoch });
    },
  );

  app.patch(
    "/modules",
    requirePermission("modules:manage"),
    validateJson(UpdateModulesSchema, "settings.invalidModulesPayload"),
    async (c) => {
      const db = c.get("db");
      const rawDb = c.get("rawDb");
      const timing = c.get("timing");
      const input = c.req.valid<InferOutput<typeof UpdateModulesSchema>>("json");

      for (const id of Object.keys(input.modules)) {
        if (!knownModuleIds.has(id)) {
          throw new AppError("BAD_REQUEST", 400, "settings.unknownModule", {
            params: { id },
          });
        }
      }

      const existing = await timing.time("modules_read", () =>
        readSetting<Record<string, boolean>>(db, SETTING_KEYS.MODULES_STATES, {}),
      );
      const merged = resolveModuleStates({ ...existing, ...input.modules }, extraManifests);
      const cacheEpoch = await timing.time("modules_write", () =>
        upsertSiteSettingsWithEpochBump(rawDb, [
          { key: SETTING_KEYS.MODULES_STATES, value: merged, isPublic: true },
        ]),
      );
      invalidateFeatureStatesCache(c.env.DB);
      return c.json({ ok: true, modules: merged, cacheEpoch });
    },
  );

  app.patch(
    "/theme",
    requirePermission("site:manage"),
    validateJson(UpdateThemeSchema, "settings.invalidThemePayload"),
    async (c) => {
      const rawDb = c.get("rawDb");
      const timing = c.get("timing");
      const input = c.req.valid<InferOutput<typeof UpdateThemeSchema>>("json");
      const matched = themes.find((t) => t.id === input.activeThemeId);
      if (!matched) {
        throw new AppError("NOT_FOUND", 404, "settings.themeNotRegistered", {
          params: { themeId: input.activeThemeId },
        });
      }

      const sanitized = resolveThemeSettings(matched.settingsSchema, input.themeSettings);
      const cacheEpoch = await timing.time("theme_write", () =>
        upsertSiteSettingsWithEpochBump(rawDb, [
          { key: SETTING_KEYS.THEME_ACTIVE, value: matched.id, isPublic: true },
          {
            key: `${SETTING_KEYS.THEME_SETTINGS_PREFIX}${matched.id}`,
            value: sanitized,
            isPublic: true,
          },
        ]),
      );

      return c.json({
        ok: true,
        activeThemeId: matched.id,
        themeSettings: sanitized,
        cacheEpoch,
      });
    },
  );

  return app;
}
