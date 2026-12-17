import {
  DEFAULT_R2_CACHE_CONFIG,
  normalizeR2CacheConfig,
  type R2CacheConfig,
} from "@openrin/contracts";
import { SETTING_KEYS } from "@openrin/core";
import type { AdminSettingsSection, PreserveSecretEntry } from "@openrin/plugin-kernel/server";
import { resolveMirrorBucket, resolveR2Bucket, resolveWorkersAi } from "./cf-bindings.ts";
import type { RinEnv } from "./env.ts";
import { AppError } from "./errors.ts";
import { invalidateMetaSettingCaches } from "./routes/meta.ts";
import {
  DEFAULT_AI_CONFIG,
  DEFAULT_STORAGE_S3,
  DEFAULT_WEBHOOK_CONFIG,
  type StoredAiConfig,
  type StoredStorageConfig,
  type StoredWebhookConfig,
} from "./settings-store.ts";
import { normalizeHttpUrl } from "./storage.ts";
import type { StoredTurnstilePublic } from "./turnstile.ts";
import { safeJsonParse } from "./utils.ts";

export interface JsonSectionSpec<T extends object> {
  id: string;
  key: string;
  defaults: T;
  isPublic?: boolean;
  secretField?: keyof T & string;
  toAdmin?: (stored: T, env: RinEnv) => Record<string, unknown>;
  fromInput?: (input: Record<string, unknown>, env: RinEnv, reqUrl: string) => T;
  afterWrite?: (ctx: { env: Record<string, unknown>; db: unknown }) => void;
}

export function createJsonSettingsSection<T extends object>(
  spec: JsonSectionSpec<T>,
): AdminSettingsSection {
  return {
    id: spec.id,
    read({ byKey, env }) {
      const stored = safeJsonParse<T>(byKey.get(spec.key), spec.defaults);
      if (spec.toAdmin) return spec.toAdmin(stored, env as unknown as RinEnv);
      return { ...stored } as Record<string, unknown>;
    },
    write({ input, env, reqUrl, updates, preserveSecrets }) {
      const next = spec.fromInput
        ? spec.fromInput(input, env as unknown as RinEnv, reqUrl)
        : ({ ...spec.defaults, ...input } as T);
      const secretField = spec.secretField;
      if (secretField) {
        const trimmed = String((next as Record<string, unknown>)[secretField] ?? "").trim();
        (next as Record<string, unknown>)[secretField] = trimmed;
        if (trimmed) {
          updates.push({ key: spec.key, value: next, isPublic: Boolean(spec.isPublic) });
        } else {
          preserveSecrets.push({
            key: spec.key,
            value: next,
            secretField,
          } satisfies PreserveSecretEntry);
        }
        return;
      }
      updates.push({ key: spec.key, value: next, isPublic: Boolean(spec.isPublic) });
    },
    ...(spec.afterWrite ? { afterWrite: spec.afterWrite } : {}),
  };
}

export const storageSettingsSection = createJsonSettingsSection<StoredStorageConfig>({
  id: "storage",
  key: SETTING_KEYS.STORAGE_S3,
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
        throw new AppError(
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

export const aiSettingsSection = createJsonSettingsSection<StoredAiConfig>({
  id: "ai",
  key: SETTING_KEYS.AI_CONFIG,
  defaults: DEFAULT_AI_CONFIG,
  secretField: "apiKey",
  toAdmin(stored, env) {
    const workersAi = resolveWorkersAi(env);
    return {
      apiUrl: stored.apiUrl,
      model: stored.model,
      workersAiModel: stored.workersAiModel ?? "",
      prompt: stored.prompt,
      hasApiKey: Boolean(stored.apiKey),
      workersAiBound: Boolean(workersAi),
      workersAiBindingName: workersAi?.bindingName ?? null,
    };
  },
  fromInput(input) {
    return {
      apiUrl: String(input.apiUrl ?? "").trim(),
      model: String(input.model ?? "").trim(),
      workersAiModel: String(input.workersAiModel ?? "").trim(),
      prompt: String(input.prompt ?? ""),
      apiKey: String(input.apiKey ?? "").trim(),
    };
  },
});

export const webhookSettingsSection = createJsonSettingsSection<StoredWebhookConfig>({
  id: "webhook",
  key: SETTING_KEYS.WEBHOOK_CONFIG,
  defaults: DEFAULT_WEBHOOK_CONFIG,
  secretField: "secret",
  toAdmin(stored) {
    return {
      url: stored.url,
      hasSecret: Boolean(stored.secret),
    };
  },
  fromInput(input) {
    return {
      url: String(input.url ?? "").trim(),
      secret: String(input.secret ?? "").trim(),
    };
  },
});

export const turnstileSettingsSection: AdminSettingsSection = {
  id: "turnstile",
  read({ byKey }) {
    const pub = safeJsonParse<StoredTurnstilePublic>(byKey.get(SETTING_KEYS.TURNSTILE_PUBLIC), {
      enabled: false,
      siteKey: "",
    });
    const secret = safeJsonParse<string>(byKey.get(SETTING_KEYS.TURNSTILE_SECRET), "");
    return {
      enabled: Boolean(pub.enabled),
      siteKey: pub.siteKey ?? "",
      hasSecretKey: Boolean(secret),
    };
  },
  write({ input, updates }) {
    updates.push({
      key: SETTING_KEYS.TURNSTILE_PUBLIC,
      value: {
        enabled: Boolean(input.enabled),
        siteKey: String(input.siteKey ?? "").trim(),
      },
      isPublic: true,
    });
    const nextSecret = String(input.secretKey ?? "").trim();
    if (nextSecret) {
      updates.push({
        key: SETTING_KEYS.TURNSTILE_SECRET,
        value: nextSecret,
        isPublic: false,
      });
    }
  },
};

export const r2CacheSettingsSection = createJsonSettingsSection<R2CacheConfig>({
  id: "r2Cache",
  key: SETTING_KEYS.R2_CACHE_CONFIG,
  defaults: DEFAULT_R2_CACHE_CONFIG,
  toAdmin(stored) {
    return { ...normalizeR2CacheConfig(stored) };
  },
  fromInput(input) {
    return normalizeR2CacheConfig(input);
  },
  afterWrite({ env }) {
    invalidateMetaSettingCaches((env as unknown as RinEnv).DB);
  },
});

export const HOST_SETTINGS_SECTIONS: readonly AdminSettingsSection[] = [
  storageSettingsSection,
  r2CacheSettingsSection,
  aiSettingsSection,
  webhookSettingsSection,
  turnstileSettingsSection,
];
