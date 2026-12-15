import { readSetting, SETTING_KEYS } from "@rin/core";
import type { RinDatabase } from "@rin/db";
import { AppError } from "./errors.ts";

export interface StoredTurnstilePublic {
  enabled: boolean;
  siteKey: string;
}

const TURNSTILE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export async function verifyTurnstileIfEnabled(
  db: RinDatabase,
  token: string | undefined,
  remoteIp: string | undefined,
  bypassForAdmin: boolean,
  fetchFn: (input: string | URL | Request, init?: RequestInit) => Promise<Response> = fetch,
): Promise<void> {
  if (bypassForAdmin) return;

  const [pub, secret] = await Promise.all([
    readSetting<StoredTurnstilePublic>(db, SETTING_KEYS.TURNSTILE_PUBLIC, {
      enabled: false,
      siteKey: "",
    }),
    readSetting<string>(db, SETTING_KEYS.TURNSTILE_SECRET, ""),
  ]);

  if (!pub.enabled || !pub.siteKey.trim() || !secret.trim()) {
    return;
  }

  const trimmedToken = token?.trim() ?? "";
  if (!trimmedToken) {
    throw new AppError("VALIDATION_ERROR", 400, "Please complete the Turnstile verification");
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
    throw new AppError("VALIDATION_ERROR", 400, "Turnstile verification service unavailable");
  }

  const data = (await response.json()) as { success?: boolean };
  if (!data.success) {
    throw new AppError("VALIDATION_ERROR", 400, "Turnstile verification failed, please retry");
  }
}
