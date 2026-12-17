import { AppError } from "./errors.ts";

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
  workersAiModel?: string;
  prompt: string;
  apiKey: string;
}

export interface StoredWebhookConfig {
  url: string;
  secret: string;
}

export interface StoredSiteFooter {
  footerMd: string;
  footerHtml: string;
}

export const DEFAULT_STORAGE_S3: StoredStorageConfig = {
  s3Endpoint: "",
  s3Bucket: "",
  s3Region: "auto",
  s3AccessHost: "",
  s3AccessKeyId: "",
  s3ForcePathStyle: false,
  s3Folder: "",
  s3SecretAccessKey: "",
};

export const DEFAULT_AI_CONFIG: StoredAiConfig = {
  apiUrl: "https://api.openai.com/v1",
  model: "gpt-4o-mini",
  workersAiModel: "",
  prompt: "Summarize the following article concisely in the same language.",
  apiKey: "",
};

export const DEFAULT_WEBHOOK_CONFIG: StoredWebhookConfig = {
  url: "",
  secret: "",
};

export const DEFAULT_SITE_FOOTER: StoredSiteFooter = {
  footerMd: "",
  footerHtml: "",
};

export function validateOriginUrl(raw: string): string {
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

export function resolveSecretUpdate(
  prevSecret: string,
  nextSecret: string | undefined,
  clear = false,
): string {
  if (clear) return "";
  return nextSecret?.trim() || prevSecret;
}
