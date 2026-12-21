import { SETTING_KEYS } from "@openrin/core";
import type { SettingsUpdatedPayload } from "@openrin/plugin-kernel/server";
import type { RinEnv } from "@openrin/server";
import { resolveMirrorBucket, resolveR2Bucket } from "@openrin/server/bindings";
import { AppError } from "@openrin/server/errors";
import { invalidateMetaSettingCaches } from "@openrin/server/meta";
import { createJsonSettingsSection } from "@openrin/server/settings";
import { DEFAULT_STORAGE_S3, type StoredStorageConfig } from "@openrin/server/settings-store";
import { normalizeHttpUrl } from "@openrin/server/storage";
import { safeJsonParse } from "@openrin/server/utils";

export const storageSettingsSection = createJsonSettingsSection<StoredStorageConfig>({
  id: "storage",
  key: SETTING_KEYS.STORAGE_S3,
  affectsPublicSite: false,
  defaults: DEFAULT_STORAGE_S3,
  secretField: "s3SecretAccessKey",
  toAdmin(stored, env) {
    const r2 = resolveR2Bucket(env);
    return {
      s3Endpoint: stored.s3Endpoint,
      s3Bucket: stored.s3Bucket,
      s3Region: stored.s3Region,
      s3AccessHost: stored.s3AccessHost,
      s3AccessKeyId: stored.s3AccessKeyId,
      s3ForcePathStyle: stored.s3ForcePathStyle,
      s3Folder: stored.s3Folder ?? "",
      hasSecretKey: Boolean(stored.s3SecretAccessKey),
      r2Bound: Boolean(r2),
      r2BindingName: r2?.bindingName ?? null,
    };
  },
  fromInput(input, env, reqUrl) {
    const value: StoredStorageConfig = {
      s3Endpoint: normalizeHttpUrl(String(input.s3Endpoint ?? "")),
      s3Bucket: String(input.s3Bucket ?? "").trim(),
      s3Region: String(input.s3Region ?? "").trim(),
      s3AccessHost: normalizeHttpUrl(String(input.s3AccessHost ?? "")),
      s3AccessKeyId: String(input.s3AccessKeyId ?? "").trim(),
      s3ForcePathStyle: Boolean(input.s3ForcePathStyle),
      s3Folder: String(input.s3Folder ?? "").trim(),
      s3SecretAccessKey: String(input.s3SecretAccessKey ?? "").trim(),
    };
    if (resolveMirrorBucket(env) && value.s3AccessHost) {
      let mediaOrigin = "";
      let siteOrigin = "";
      try {
        mediaOrigin = new URL(value.s3AccessHost).origin.toLowerCase();
        siteOrigin = new URL(env.SITE_ORIGIN?.trim() || reqUrl).origin.toLowerCase();
      } catch {
        // Invalid URLs will be handled or normalized elsewhere
      }
      if (mediaOrigin && siteOrigin && mediaOrigin === siteOrigin) {
        throw AppError.raw(
          "VALIDATION_ERROR",
          400,
          "Media public host (s3AccessHost) must use a separate origin from the static mirror site origin",
        );
      }
    }
    return value;
  },
  afterWrite({ env }) {
    invalidateMetaSettingCaches((env as unknown as RinEnv).DB);
  },
});

export async function handleMediaSettingsUpdated(payload: SettingsUpdatedPayload): Promise<void> {
  if (payload.changedSections.storage === undefined) return;
  const prevRaw = payload.prevByKey.get(SETTING_KEYS.STORAGE_S3);
  const prevCfg = safeJsonParse<StoredStorageConfig>(prevRaw, DEFAULT_STORAGE_S3);
  const prevAccessHost = normalizeHttpUrl(prevCfg.s3AccessHost ?? "");
  const storageUpdate =
    payload.updates.find((u) => u.key === SETTING_KEYS.STORAGE_S3)?.value ??
    payload.preserveSecrets.find((p) => p.key === SETTING_KEYS.STORAGE_S3)?.value;
  const nextAccessHost = normalizeHttpUrl(
    String((storageUpdate as { s3AccessHost?: unknown } | undefined)?.s3AccessHost ?? ""),
  );
  if (prevAccessHost === nextAccessHost) return;
  try {
    const env = payload.env as unknown as RinEnv;
    const { startMediaUrlRewriteJob } = await import("../lib/media-url-rewrite-job.ts");
    const rewriteRes = await startMediaUrlRewriteJob(payload.db as unknown as D1Database, env, {
      targetHost: nextAccessHost,
      oldHosts: prevAccessHost ? [prevAccessHost] : [],
      siteOrigin: env.SITE_ORIGIN?.trim() || new URL(payload.reqUrl).origin,
    });
    if (rewriteRes?.queued) {
      payload.responseMeta.mediaUrlRewriteQueued = true;
    }
  } catch (err) {
    console.error("[settings:storage] failed to start media URL rewrite job:", err);
  }
}
