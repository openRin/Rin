import { vValidator } from "@hono/valibot-validator";
import {
  type AdminSettingsResponse,
  type ThemeMetadata,
  UpdateModulesSchema,
  UpdateSiteSettingsSchema,
  UpdateThemeSchema,
} from "@rin/contracts";
import {
  bumpCacheEpoch,
  DirectDataProvider,
  readSetting,
  resolveModuleStates,
  SETTING_KEYS,
  upsertSiteSetting,
} from "@rin/core";
import { resolveThemeSettings } from "@rin/theme-sdk";
import { Hono } from "hono";
import type { ServerEnv } from "../env.ts";
import { AppError, errorPayload } from "../errors.ts";
import { requirePermission } from "../middleware/auth.ts";
import type { StoredGitHubOAuthConfig } from "./oauth.ts";

export interface StoredStorageConfig {
  s3Endpoint: string;
  s3Bucket: string;
  s3Region: string;
  s3AccessHost: string;
  s3AccessKeyId: string;
  s3ForcePathStyle: boolean;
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

function validateOriginUrl(raw: string): string {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error("Invalid protocol");
    }
    return parsed.origin;
  } catch {
    throw new AppError("VALIDATION_ERROR", 400, `Invalid CORS origin: ${raw}`);
  }
}

export function createAdminSettingsRoutes(themes: readonly ThemeMetadata[] = []) {
  const app = new Hono<ServerEnv>();

  app.get("/settings", requirePermission("site:manage"), async (c) => {
    const db = c.get("db");
    const provider = new DirectDataProvider(db);
    const site = await provider.getSiteContext();

    const [corsOrigins, oauthGithub, storage, ai, webhook, commentsCfg, friendsCfg] =
      await Promise.all([
        readSetting<string[]>(db, SETTING_KEYS.ADMIN_CORS_ORIGINS, []),
        readSetting<StoredGitHubOAuthConfig>(db, SETTING_KEYS.OAUTH_GITHUB, {
          enabled: false,
          clientId: "",
          clientSecret: "",
        }),
        readSetting<StoredStorageConfig>(db, SETTING_KEYS.STORAGE_S3, {
          s3Endpoint: "",
          s3Bucket: "",
          s3Region: "auto",
          s3AccessHost: "",
          s3AccessKeyId: "",
          s3ForcePathStyle: false,
          s3SecretAccessKey: "",
        }),
        readSetting<StoredAiConfig>(db, SETTING_KEYS.AI_CONFIG, {
          apiUrl: "https://api.openai.com/v1",
          model: "gpt-4o-mini",
          prompt: "Summarize the following article concisely in the same language.",
          apiKey: "",
        }),
        readSetting<StoredWebhookConfig>(db, SETTING_KEYS.WEBHOOK_CONFIG, {
          url: "",
          secret: "",
        }),
        readSetting<StoredCommentsConfig>(db, SETTING_KEYS.COMMENTS_CONFIG, {
          requireApproval: false,
        }),
        readSetting<StoredFriendsConfig>(db, SETTING_KEYS.FRIENDS_CONFIG, {
          autoAccept: false,
        }),
      ]);

    const activeTheme = themes.find((t) => t.id === site.activeThemeId) ?? themes[0];
    const resolvedThemeSettings = activeTheme
      ? resolveThemeSettings(activeTheme.settingsSchema, site.themeSettings)
      : site.themeSettings;

    const payload: AdminSettingsResponse = {
      siteName: site.siteName,
      siteDescription: site.siteDescription,
      siteAvatar: site.siteAvatar,
      pageSize: site.pageSize,
      i18n: site.i18n,
      activeThemeId: site.activeThemeId,
      themeSettings: resolvedThemeSettings,
      themes: [...themes],
      modules: site.modules,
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
        hasSecretKey: Boolean(storage.s3SecretAccessKey),
      },
      ai: {
        apiUrl: ai.apiUrl,
        model: ai.model,
        prompt: ai.prompt,
        hasApiKey: Boolean(ai.apiKey),
      },
      webhook: {
        url: webhook.url,
        hasSecret: Boolean(webhook.secret),
      },
      comments: commentsCfg,
      friends: friendsCfg,
    };

    return c.json(payload);
  });

  app.patch(
    "/settings",
    requirePermission("site:manage"),
    vValidator("json", UpdateSiteSettingsSchema, (result, c) => {
      if (!result.success) {
        return c.json(
          errorPayload("VALIDATION_ERROR", "Invalid settings payload", result.issues),
          400,
        );
      }
    }),
    async (c) => {
      const db = c.get("db");
      const input = c.req.valid("json");

      if (input.siteName !== undefined) {
        await upsertSiteSetting(db, SETTING_KEYS.SITE_NAME, input.siteName, true);
      }
      if (input.siteDescription !== undefined) {
        await upsertSiteSetting(db, SETTING_KEYS.SITE_DESCRIPTION, input.siteDescription, true);
      }
      if (input.siteAvatar !== undefined) {
        await upsertSiteSetting(db, SETTING_KEYS.SITE_AVATAR, input.siteAvatar, true);
      }
      if (input.pageSize !== undefined) {
        await upsertSiteSetting(db, SETTING_KEYS.SITE_PAGE_SIZE, input.pageSize, true);
      }
      if (input.i18n !== undefined) {
        const enabled = input.i18n.enabledLocales.includes(input.i18n.defaultLocale)
          ? input.i18n.enabledLocales
          : [input.i18n.defaultLocale, ...input.i18n.enabledLocales];
        await upsertSiteSetting(
          db,
          SETTING_KEYS.I18N_CONFIG,
          { ...input.i18n, enabledLocales: enabled },
          true,
        );
      }
      if (input.corsOrigins !== undefined) {
        const normalized = [...new Set(input.corsOrigins.map(validateOriginUrl))];
        await upsertSiteSetting(db, SETTING_KEYS.ADMIN_CORS_ORIGINS, normalized, false);
      }

      if (input.oauth?.github) {
        const prev = await readSetting<StoredGitHubOAuthConfig>(db, SETTING_KEYS.OAUTH_GITHUB, {
          enabled: false,
          clientId: "",
          clientSecret: "",
        });
        const nextSecret = input.oauth.github.clientSecret?.trim()
          ? input.oauth.github.clientSecret.trim()
          : prev.clientSecret;
        await upsertSiteSetting(
          db,
          SETTING_KEYS.OAUTH_GITHUB,
          {
            enabled: input.oauth.github.enabled,
            clientId: input.oauth.github.clientId,
            clientSecret: nextSecret,
          },
          false,
        );
      }

      if (input.storage) {
        const prev = await readSetting<StoredStorageConfig>(db, SETTING_KEYS.STORAGE_S3, {
          s3Endpoint: "",
          s3Bucket: "",
          s3Region: "auto",
          s3AccessHost: "",
          s3AccessKeyId: "",
          s3ForcePathStyle: false,
          s3SecretAccessKey: "",
        });
        const nextSecret = input.storage.s3SecretAccessKey?.trim()
          ? input.storage.s3SecretAccessKey.trim()
          : prev.s3SecretAccessKey;
        await upsertSiteSetting(
          db,
          SETTING_KEYS.STORAGE_S3,
          {
            s3Endpoint: input.storage.s3Endpoint,
            s3Bucket: input.storage.s3Bucket,
            s3Region: input.storage.s3Region,
            s3AccessHost: input.storage.s3AccessHost,
            s3AccessKeyId: input.storage.s3AccessKeyId,
            s3ForcePathStyle: Boolean(input.storage.s3ForcePathStyle),
            s3SecretAccessKey: nextSecret,
          },
          false,
        );
      }

      if (input.ai) {
        const prev = await readSetting<StoredAiConfig>(db, SETTING_KEYS.AI_CONFIG, {
          apiUrl: "https://api.openai.com/v1",
          model: "gpt-4o-mini",
          prompt: "Summarize the following article concisely in the same language.",
          apiKey: "",
        });
        const nextKey = input.ai.apiKey?.trim() ? input.ai.apiKey.trim() : prev.apiKey;
        await upsertSiteSetting(
          db,
          SETTING_KEYS.AI_CONFIG,
          {
            apiUrl: input.ai.apiUrl,
            model: input.ai.model,
            prompt: input.ai.prompt,
            apiKey: nextKey,
          },
          false,
        );
      }

      if (input.webhook) {
        const prev = await readSetting<StoredWebhookConfig>(db, SETTING_KEYS.WEBHOOK_CONFIG, {
          url: "",
          secret: "",
        });
        const nextSecret = input.webhook.secret?.trim() ? input.webhook.secret.trim() : prev.secret;
        await upsertSiteSetting(
          db,
          SETTING_KEYS.WEBHOOK_CONFIG,
          { url: input.webhook.url, secret: nextSecret },
          false,
        );
      }

      if (input.comments) {
        await upsertSiteSetting(db, SETTING_KEYS.COMMENTS_CONFIG, input.comments, false);
      }

      if (input.friends) {
        await upsertSiteSetting(db, SETTING_KEYS.FRIENDS_CONFIG, input.friends, false);
      }

      const cacheEpoch = await bumpCacheEpoch(db);
      return c.json({ ok: true, cacheEpoch });
    },
  );

  app.patch(
    "/modules",
    requirePermission("modules:manage"),
    vValidator("json", UpdateModulesSchema, (result, c) => {
      if (!result.success) {
        return c.json(
          errorPayload("VALIDATION_ERROR", "Invalid modules payload", result.issues),
          400,
        );
      }
    }),
    async (c) => {
      const db = c.get("db");
      const input = c.req.valid("json");
      const existing = await readSetting<Record<string, boolean>>(
        db,
        SETTING_KEYS.MODULES_STATES,
        {},
      );
      const merged = resolveModuleStates({ ...existing, ...input.modules });
      await upsertSiteSetting(db, SETTING_KEYS.MODULES_STATES, merged, true);
      const cacheEpoch = await bumpCacheEpoch(db);
      return c.json({ ok: true, modules: merged, cacheEpoch });
    },
  );

  app.patch(
    "/theme",
    requirePermission("site:manage"),
    vValidator("json", UpdateThemeSchema, (result, c) => {
      if (!result.success) {
        return c.json(
          errorPayload("VALIDATION_ERROR", "Invalid theme payload", result.issues),
          400,
        );
      }
    }),
    async (c) => {
      const db = c.get("db");
      const input = c.req.valid("json");
      const matched = themes.find((t) => t.id === input.activeThemeId);
      if (!matched) {
        throw new AppError("NOT_FOUND", 404, `Theme "${input.activeThemeId}" is not registered`);
      }

      const sanitized = resolveThemeSettings(matched.settingsSchema, input.themeSettings);
      await upsertSiteSetting(db, SETTING_KEYS.THEME_ACTIVE, matched.id, true);
      await upsertSiteSetting(
        db,
        `${SETTING_KEYS.THEME_SETTINGS_PREFIX}${matched.id}`,
        sanitized,
        true,
      );
      const cacheEpoch = await bumpCacheEpoch(db);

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
