import { SETTING_KEYS } from "@openrin/core";
import type { RinDatabase } from "@openrin/db";
import { AppError } from "@openrin/server/errors";
import { safeJsonParse } from "@openrin/server/utils";

export interface StoredTurnstilePublic {
  enabled: boolean;
  siteKey: string;
}

const TURNSTILE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export async function verifyTurnstileWithConfig(
  pub: StoredTurnstilePublic,
  secret: string,
  token: string | undefined,
  remoteIp: string | undefined,
  fetchFn: (input: string | URL | Request, init?: RequestInit) => Promise<Response> = fetch,
): Promise<void> {
  if (!pub.enabled || !pub.siteKey.trim() || !secret.trim()) {
    return;
  }

  const trimmedToken = token?.trim() ?? "";
  if (!trimmedToken) {
    throw new AppError("VALIDATION_ERROR", 400, "turnstile.required");
  }

  const form = new URLSearchParams({
    secret: secret.trim(),
    response: trimmedToken,
  });
  if (remoteIp) {
    form.set("remoteip", remoteIp);
  }

  const response = await fetchFn(TURNSTILE_VERIFY_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });

  if (!response.ok) {
    throw new AppError("VALIDATION_ERROR", 400, "turnstile.unavailable");
  }

  const data = (await response.json()) as { success?: boolean };
  if (!data.success) {
    throw new AppError("VALIDATION_ERROR", 400, "turnstile.failed");
  }
}

export async function verifyTurnstileIfEnabled(
  db: RinDatabase,
  token: string | undefined,
  remoteIp: string | undefined,
  bypassForAdmin: boolean,
  fetchFn: (input: string | URL | Request, init?: RequestInit) => Promise<Response> = fetch,
): Promise<void> {
  if (bypassForAdmin) return;

  const res = await db
    .prepare("SELECT key, value_json FROM site_settings WHERE key IN (?, ?)")
    .bind(SETTING_KEYS.TURNSTILE_PUBLIC, SETTING_KEYS.TURNSTILE_SECRET)
    .all<{ key: string; value_json: string }>();

  const map = new Map((res.results ?? []).map((r) => [r.key, r.value_json]));
  const pub = safeJsonParse<StoredTurnstilePublic>(map.get(SETTING_KEYS.TURNSTILE_PUBLIC), {
    enabled: false,
    siteKey: "",
  });
  const secret = safeJsonParse<string>(map.get(SETTING_KEYS.TURNSTILE_SECRET), "");

  await verifyTurnstileWithConfig(pub, secret, token, remoteIp, fetchFn);
}
