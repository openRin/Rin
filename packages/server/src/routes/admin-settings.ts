import {
  type AdminSettingsResponse,
  BUILTIN_FEATURE_MANIFESTS,
  type FeatureManifest,
  type InferOutput,
  type MirrorStatusDTO,
  type MirrorSyncJobDTO,
  type ThemeMetadata,
  UpdateModulesSchema,
  UpdateSiteSettingsSchema,
  UpdateThemeSchema,
} from "@openrin/contracts";
import {
  parseCacheEpochFromBatchResult,
  parseLockedModuleIds,
  parseSiteSettingsRows,
  prepareCacheEpochBumpStatement,
  resolveModuleStates,
  SETTING_KEYS,
  type SiteSettingBatchEntry,
  upsertSiteSettingsWithEpochBump,
} from "@openrin/core";
import { renderMarkdownEdgeFallback } from "@openrin/markdown/edge";
import { resolveThemeSettings } from "@openrin/theme-sdk";
import { resolveMirrorBucket, resolveR2Bucket, resolveWorkersAi } from "../cf-bindings.ts";
import type { RinEnv, ServerEnv } from "../env.ts";
import { AppError, validateJson } from "../errors.ts";
import { requirePermission } from "../middleware/auth.ts";
import { invalidateCorsOriginsCache } from "../middleware/cors.ts";
import { invalidateFeatureStatesCache } from "../middleware/feature.ts";
import { invalidateServerPluginSnapshot, type ServerPluginHost } from "../plugin-host.ts";
import { Router } from "../router.ts";
import { invalidateOAuthConfigCache } from "../runtime-caches.ts";
import {
  DEFAULT_AI_CONFIG,
  DEFAULT_COMMENTS_CONFIG,
  DEFAULT_FRIENDS_CONFIG,
  DEFAULT_FRIENDS_NOTICE,
  DEFAULT_OAUTH_GITHUB,
  DEFAULT_SITE_FOOTER,
  DEFAULT_STORAGE_S3,
  DEFAULT_WEBHOOK_CONFIG,
  type StoredAiConfig,
  type StoredCommentsConfig,
  type StoredFriendsConfig,
  type StoredFriendsNotice,
  type StoredGitHubOAuthConfig,
  type StoredSiteFooter,
  type StoredStorageConfig,
  type StoredWebhookConfig,
  validateOriginUrl,
} from "../settings-store.ts";
import { normalizeHttpUrl } from "../storage.ts";
import type { StoredTurnstilePublic } from "../turnstile.ts";
import { safeJsonParse } from "../utils.ts";
import { invalidateMetaSettingCaches } from "./meta.ts";

export type {
  StoredAiConfig,
  StoredCommentsConfig,
  StoredFriendsConfig,
  StoredFriendsNotice,
  StoredSiteFooter,
  StoredStorageConfig,
  StoredWebhookConfig,
};

interface RawSettingRow {
  key: string;
  value_json: string;
  is_public?: number;
}

export function createAdminSettingsRoutes(
  themes: readonly ThemeMetadata[] = [],
  moduleManifests: readonly FeatureManifest[] = BUILTIN_FEATURE_MANIFESTS,
  staticLockedIds: readonly string[] = [],
  onMirrorSync?: (
    origin: string,
    env: RinEnv,
    options?: { background?: boolean; waitUntil?: (promise: Promise<unknown>) => void },
  ) => Promise<Record<string, unknown>>,
  host?: ServerPluginHost,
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
    const lockedIds = parseLockedModuleIds(
      c.env.RIN_FORCE_PLUGINS,
      moduleManifests,
      staticLockedIds,
    );
    const lockSig = [...lockedIds].sort().join(",");
    const etag = `W/"admin-settings-e${site.cacheEpoch}-${r2?.bindingName ?? "none"}-${workersAi?.bindingName ?? "none"}-${bundleSig}-${lockSig}"`;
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
    const effectiveManifests = moduleManifests.map((m) =>
      lockedIds.has(m.id) ? { ...m, locked: true } : m,
    );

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
      modules: resolveModuleStates(site.modules, extraManifests, lockedIds),
      moduleManifests: effectiveManifests,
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
        workersAiModel: ai.workersAiModel ?? "",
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

      const updates: SiteSettingBatchEntry[] = [];
      const preserveSecretUpdates: Array<{
        key: string;
        value: unknown;
        secretField: string;
      }> = [];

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
        const trimmedSecret = input.oauth.github.clientSecret?.trim() ?? "";
        const value = {
          enabled: input.oauth.github.enabled,
          clientId: input.oauth.github.clientId,
          clientSecret: trimmedSecret,
        };
        if (trimmedSecret) {
          updates.push({ key: SETTING_KEYS.OAUTH_GITHUB, value, isPublic: false });
        } else {
          preserveSecretUpdates.push({
            key: SETTING_KEYS.OAUTH_GITHUB,
            value,
            secretField: "clientSecret",
          });
        }
      }

      if (input.storage) {
        const trimmedSecret = input.storage.s3SecretAccessKey?.trim() ?? "";
        const value = {
          s3Endpoint: normalizeHttpUrl(input.storage.s3Endpoint),
          s3Bucket: input.storage.s3Bucket,
          s3Region: input.storage.s3Region,
          s3AccessHost: normalizeHttpUrl(input.storage.s3AccessHost),
          s3AccessKeyId: input.storage.s3AccessKeyId,
          s3ForcePathStyle: Boolean(input.storage.s3ForcePathStyle),
          s3Folder: input.storage.s3Folder ?? "",
          s3SecretAccessKey: trimmedSecret,
        };
        if (resolveMirrorBucket(c.env) && value.s3AccessHost) {
          let mediaOrigin = "";
          let siteOrigin = "";
          try {
            mediaOrigin = new URL(value.s3AccessHost).origin.toLowerCase();
            siteOrigin = new URL(c.env.SITE_ORIGIN?.trim() || c.req.url).origin.toLowerCase();
          } catch {
            // Invalid URLs will be handled or normalized elsewhere
          }
          if (mediaOrigin && siteOrigin && mediaOrigin === siteOrigin) {
            throw new AppError(
              "VALIDATION_ERROR",
              400,
              "Media public host (s3AccessHost) must use a separate origin from the static mirror site origin",
            );
          }
        }
        if (trimmedSecret) {
          updates.push({ key: SETTING_KEYS.STORAGE_S3, value, isPublic: false });
        } else {
          preserveSecretUpdates.push({
            key: SETTING_KEYS.STORAGE_S3,
            value,
            secretField: "s3SecretAccessKey",
          });
        }
      }

      if (input.ai) {
        const trimmedKey = input.ai.apiKey?.trim() ?? "";
        const value = {
          apiUrl: input.ai.apiUrl,
          model: input.ai.model,
          workersAiModel: input.ai.workersAiModel ?? "",
          prompt: input.ai.prompt,
          apiKey: trimmedKey,
        };
        if (trimmedKey) {
          updates.push({ key: SETTING_KEYS.AI_CONFIG, value, isPublic: false });
        } else {
          preserveSecretUpdates.push({
            key: SETTING_KEYS.AI_CONFIG,
            value,
            secretField: "apiKey",
          });
        }
      }

      if (input.webhook) {
        const trimmedSecret = input.webhook.secret?.trim() ?? "";
        const value = { url: input.webhook.url, secret: trimmedSecret };
        if (trimmedSecret) {
          updates.push({ key: SETTING_KEYS.WEBHOOK_CONFIG, value, isPublic: false });
        } else {
          preserveSecretUpdates.push({
            key: SETTING_KEYS.WEBHOOK_CONFIG,
            value,
            secretField: "secret",
          });
        }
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
        async () => {
          const nowIso = new Date().toISOString();
          const stmts = [
            ...updates.map((entry) =>
              rawDb
                .prepare(
                  "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, is_public = excluded.is_public, updated_at = excluded.updated_at",
                )
                .bind(entry.key, JSON.stringify(entry.value), entry.isPublic ? 1 : 0, nowIso),
            ),
            ...preserveSecretUpdates.map((entry) =>
              rawDb
                .prepare(
                  `INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 0, ?) ON CONFLICT(key) DO UPDATE SET value_json = json_set(excluded.value_json, '$.${entry.secretField}', COALESCE(json_extract(site_settings.value_json, '$.${entry.secretField}'), '')), is_public = excluded.is_public, updated_at = excluded.updated_at`,
                )
                .bind(entry.key, JSON.stringify(entry.value), nowIso),
            ),
            prepareCacheEpochBumpStatement(rawDb, nowIso),
          ];
          const results = await rawDb.batch(stmts);
          return parseCacheEpochFromBatchResult(results[results.length - 1]);
        },
        `${updates.length + preserveSecretUpdates.length} keys`,
      );

      if (input.corsOrigins !== undefined) {
        invalidateCorsOriginsCache();
      }
      if (input.siteFavicon !== undefined || input.storage !== undefined) {
        invalidateMetaSettingCaches(c.env.DB);
      }
      if (input.oauth !== undefined) {
        invalidateOAuthConfigCache(c.env.DB);
      }

      return c.json({ ok: true, cacheEpoch });
    },
  );

  app.patch(
    "/modules",
    requirePermission("modules:manage"),
    validateJson(UpdateModulesSchema, "settings.invalidModulesPayload"),
    async (c) => {
      const rawDb = c.get("rawDb");
      const timing = c.get("timing");
      const input = c.req.valid<InferOutput<typeof UpdateModulesSchema>>("json");

      const lockedIds = parseLockedModuleIds(
        c.env.RIN_FORCE_PLUGINS,
        moduleManifests,
        staticLockedIds,
      );
      for (const [id, enabled] of Object.entries(input.modules)) {
        if (!knownModuleIds.has(id)) {
          throw new AppError("BAD_REQUEST", 400, "settings.unknownModule", {
            params: { id },
          });
        }
        if (!enabled && lockedIds.has(id)) {
          throw new AppError("FORBIDDEN", 403, "settings.moduleLocked", {
            params: { id },
          });
        }
      }

      const nowIso = new Date().toISOString();
      const forcedPatch: Record<string, boolean> = { ...input.modules };
      for (const id of lockedIds) {
        forcedPatch[id] = true;
      }
      const defaultMerged = resolveModuleStates(forcedPatch, extraManifests, lockedIds);
      const patchJson = JSON.stringify(forcedPatch);
      const batchResults = await timing.time("modules_write", () =>
        rawDb.batch([
          rawDb
            .prepare(
              "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 1, ?) ON CONFLICT(key) DO UPDATE SET value_json = json_patch(COALESCE(site_settings.value_json, '{}'), ?), is_public = 1, updated_at = excluded.updated_at RETURNING value_json",
            )
            .bind(SETTING_KEYS.MODULES_STATES, JSON.stringify(defaultMerged), nowIso, patchJson),
          prepareCacheEpochBumpStatement(rawDb, nowIso),
        ]),
      );

      const rawValue = (batchResults[0]?.results?.[0] as { value_json?: string } | undefined)
        ?.value_json;
      const merged = resolveModuleStates(
        safeJsonParse<Record<string, boolean>>(rawValue, defaultMerged),
        extraManifests,
        lockedIds,
      );
      const cacheEpoch = parseCacheEpochFromBatchResult(batchResults[1]);
      invalidateFeatureStatesCache(c.env.DB);
      invalidateServerPluginSnapshot(c.env.DB);
      if (host) {
        // Auto-apply pending migrations for any newly enabled plugin
        const newlyEnabledMigs = host
          .getAllMigrations()
          .filter((m) => m.pluginId && merged[m.pluginId]);
        if (newlyEnabledMigs.length > 0) {
          const { applyPendingMigrations } = await import("@openrin/db/migrations");
          await applyPendingMigrations(rawDb, newlyEnabledMigs).catch(() => {});
        }
        await host.reconcile(c.env, c.env.DB);
      }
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

  app.get("/migrations", requirePermission("site:manage"), async (c) => {
    const { getMigrationStatus } = await import("@openrin/db/migrations");
    const status = await getMigrationStatus(c.get("rawDb"), host?.getAllMigrations());
    return c.json(status);
  });

  app.post("/migrations/apply", requirePermission("site:manage"), async (c) => {
    const { applyPendingMigrations } = await import("@openrin/db/migrations");
    const result = await applyPendingMigrations(c.get("rawDb"), host?.getAllMigrations());
    invalidateFeatureStatesCache(c.env.DB);
    invalidateServerPluginSnapshot(c.get("rawDb"));
    invalidateMetaSettingCaches();
    return c.json(result);
  });

  app.get("/mirror/status", requirePermission("site:manage"), async (c) => {
    const mirror = resolveMirrorBucket(c.env);
    const siteOrigin = c.env.SITE_ORIGIN?.trim() || null;
    if (!mirror) {
      const status: MirrorStatusDTO = {
        bound: false,
        bindingName: null,
        initialized: false,
        pageCount: 0,
        epoch: null,
        siteOrigin,
        job: null,
      };
      return c.json(status);
    }
    let pageCount = 0;
    let epoch: number | null = null;
    let initialized = false;
    let job: MirrorSyncJobDTO | null = null;
    const [manifestObj, progressObj] = await Promise.all([
      mirror.bucket.get("_rin_mirror_manifest.json").catch(() => null),
      mirror.bucket.get("_rin_mirror_progress.json").catch(() => null),
    ]);
    try {
      if (manifestObj) {
        const parsed = JSON.parse(await manifestObj.text()) as { epoch?: unknown; keys?: unknown };
        if (Array.isArray(parsed.keys)) {
          pageCount = parsed.keys.length;
          initialized = pageCount > 0;
        }
        if (typeof parsed.epoch === "number" && Number.isFinite(parsed.epoch)) {
          epoch = parsed.epoch;
        }
      }
    } catch {
      // Uninitialized or unreadable manifest treated as not yet synced
    }
    try {
      if (progressObj) {
        const parsedJob = JSON.parse(await progressObj.text()) as MirrorSyncJobDTO;
        if (parsedJob && typeof parsedJob.status === "string") {
          if (
            parsedJob.status === "running" &&
            Date.now() - Date.parse(parsedJob.updatedAt) > 120_000
          ) {
            job = {
              ...parsedJob,
              status: "failed",
              finishedAt: parsedJob.updatedAt,
              error: "Sync timed out or was interrupted",
            };
          } else {
            job = parsedJob;
          }
        }
      }
    } catch {
      // Ignore malformed progress marker
    }
    const status: MirrorStatusDTO = {
      bound: true,
      bindingName: mirror.bindingName,
      initialized,
      pageCount,
      epoch,
      siteOrigin,
      job,
    };
    return c.json(status);
  });

  app.post("/mirror/sync", requirePermission("site:manage"), async (c) => {
    if (!resolveMirrorBucket(c.env) || !onMirrorSync) {
      throw new AppError("BAD_REQUEST", 400, "R2 mirror bucket (SITE_BUCKET) is not configured");
    }
    const origin = c.env.SITE_ORIGIN?.trim() || new URL(c.req.url).origin;
    const background = new URL(c.req.url).searchParams.get("background") === "1";
    const waitUntil =
      c.executionCtx && typeof c.executionCtx.waitUntil === "function"
        ? (p: Promise<unknown>) => c.executionCtx!.waitUntil(p)
        : undefined;
    const result = await onMirrorSync(origin, c.env, { background, waitUntil });
    return c.json(result, result.accepted === true ? 202 : 200);
  });

  return app;
}
