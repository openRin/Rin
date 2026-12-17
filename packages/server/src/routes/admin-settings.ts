import {
  BUILTIN_FEATURE_MANIFESTS,
  type FeatureManifest,
  type InferOutput,
  type ThemeMetadata,
  UpdateSiteSettingsSchema,
} from "@openrin/contracts";
import {
  parseCacheEpochFromBatchResult,
  prepareCacheEpochBumpStatement,
  SETTING_KEYS,
} from "@openrin/core";
import type { ServerEnv } from "../env.ts";
import { AppError, validateJson } from "../errors.ts";
import { requirePermission } from "../middleware/auth.ts";
import { invalidateCorsOriginsCache } from "../middleware/cors.ts";
import type { ServerPluginHost } from "../plugin-host.ts";
import { Router } from "../router.ts";
import { DEFAULT_STORAGE_S3, type StoredStorageConfig } from "../settings-store.ts";
import { normalizeHttpUrl } from "../storage.ts";
import { safeJsonParse } from "../utils.ts";
import {
  buildAdminSettingsResponse,
  collectSettingsSections,
  collectSiteSettingsPatch,
  type RawSettingRow,
} from "./admin-settings-helpers.ts";
import { invalidateMetaSettingCaches } from "./meta.ts";

export function createAdminSettingsRoutes(
  themes: readonly ThemeMetadata[] = [],
  moduleManifests: readonly FeatureManifest[] = BUILTIN_FEATURE_MANIFESTS,
  staticLockedIds: readonly string[] = [],
  host?: ServerPluginHost,
) {
  const app = new Router<ServerEnv>();
  const bundleSig = `${themes.map((t) => `${t.id}@${t.version}`).join(",")}|${moduleManifests.map((m) => m.id).join(",")}`;

  app.get("/", requirePermission("site:manage"), async (c) => {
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

    host?.primeSnapshotFromSettingsMap(c.env, rawDb, byKey);
    const sectionsList = await collectSettingsSections(host);
    const { etag, payload } = buildAdminSettingsResponse({
      env: c.env,
      byKey,
      publicRows,
      sectionsList,
      themes,
      moduleManifests,
      staticLockedIds,
      bundleSig,
    });

    c.header("ETag", etag);
    c.header("Cache-Control", "private, no-cache");
    if (c.req.header("If-None-Match") === etag) {
      return c.body(null, 304);
    }
    return c.json(payload);
  });

  app.patch(
    "/",
    requirePermission("site:manage"),
    validateJson(UpdateSiteSettingsSchema, "settings.invalidPayload"),
    async (c) => {
      const rawDb = c.get("rawDb");
      const timing = c.get("timing");
      const input = c.req.valid<InferOutput<typeof UpdateSiteSettingsSchema>>("json");
      const envRecord = c.env as unknown as Record<string, unknown>;

      const { updates, preserveSecrets, touchedSections } = await collectSiteSettingsPatch({
        input,
        env: c.env,
        reqUrl: c.req.url,
        host,
      });

      let prevAccessHost: string | undefined;
      if (input.sections?.storage !== undefined) {
        const prevRow = await rawDb
          .prepare("SELECT value_json FROM site_settings WHERE key = ?")
          .bind(SETTING_KEYS.STORAGE_S3)
          .first<{ value_json: string }>();
        const prevCfg = safeJsonParse<StoredStorageConfig>(prevRow?.value_json, DEFAULT_STORAGE_S3);
        prevAccessHost = normalizeHttpUrl(prevCfg.s3AccessHost ?? "");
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
            ...preserveSecrets.map((entry) => {
              if (!/^[a-zA-Z0-9_]+$/.test(entry.secretField)) {
                throw new AppError("VALIDATION_ERROR", 400, "settings.invalidPayload");
              }
              return rawDb
                .prepare(
                  `INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 0, ?) ON CONFLICT(key) DO UPDATE SET value_json = json_set(excluded.value_json, '$.${entry.secretField}', COALESCE(json_extract(site_settings.value_json, '$.${entry.secretField}'), '')), is_public = excluded.is_public, updated_at = excluded.updated_at`,
                )
                .bind(entry.key, JSON.stringify(entry.value), nowIso);
            }),
            prepareCacheEpochBumpStatement(rawDb, nowIso),
          ];
          const results = await rawDb.batch(stmts);
          return parseCacheEpochFromBatchResult(results[results.length - 1]);
        },
        `${updates.length + preserveSecrets.length} keys`,
      );

      if (input.corsOrigins !== undefined) {
        invalidateCorsOriginsCache(c.env.DB);
      }
      if (input.siteFavicon !== undefined) {
        invalidateMetaSettingCaches(c.env.DB);
      }
      for (const sec of touchedSections) {
        try {
          await sec.afterWrite?.({ env: envRecord, db: c.env.DB });
        } catch (err) {
          console.error(`[settings:${sec.id}] afterWrite failed:`, err);
        }
      }

      let mediaUrlRewriteQueued = false;
      if (input.sections?.storage !== undefined) {
        const storageUpdate =
          updates.find((u) => u.key === SETTING_KEYS.STORAGE_S3)?.value ??
          preserveSecrets.find((p) => p.key === SETTING_KEYS.STORAGE_S3)?.value;
        const nextAccessHost = normalizeHttpUrl(
          String((storageUpdate as { s3AccessHost?: unknown } | undefined)?.s3AccessHost ?? ""),
        );
        if (prevAccessHost !== undefined && prevAccessHost !== nextAccessHost) {
          try {
            const rewriteRes = (await c.get("pluginHost")?.kernel.emit.bail(
              "media:start-url-rewrite" as never,
              {
                db: rawDb,
                env: c.env,
                opts: {
                  targetHost: nextAccessHost,
                  oldHosts: prevAccessHost ? [prevAccessHost] : [],
                  siteOrigin: c.env.SITE_ORIGIN?.trim() || new URL(c.req.url).origin,
                },
              } as never,
            )) as { queued?: boolean } | undefined;
            mediaUrlRewriteQueued = Boolean(rewriteRes?.queued);
          } catch (err) {
            console.error("[settings:storage] failed to start media URL rewrite job:", err);
          }
        }
      }

      return c.json({
        ok: true,
        cacheEpoch,
        ...(mediaUrlRewriteQueued ? { mediaUrlRewriteQueued } : {}),
      });
    },
  );

  return app;
}
