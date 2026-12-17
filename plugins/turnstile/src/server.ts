import { SETTING_KEYS } from "@openrin/core";
import { type AdminSettingsSection, defineServerPlugin } from "@openrin/plugin-kernel/server";
import { safeJsonParse } from "@openrin/server/utils";
import {
  type StoredTurnstilePublic,
  verifyTurnstileIfEnabled,
  verifyTurnstileWithConfig,
} from "./verify.ts";

export type { StoredTurnstilePublic };

export interface TurnstileService {
  verify: typeof verifyTurnstileIfEnabled;
  verifyWithConfig: typeof verifyTurnstileWithConfig;
}

declare module "@openrin/plugin-kernel" {
  interface Services {
    turnstile: TurnstileService;
  }
}

const turnstileSettingsSection: AdminSettingsSection = {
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

export const turnstileServerPlugin = defineServerPlugin({
  id: "turnstile",
  name: "Turnstile Verification",
  description: "Cloudflare Turnstile human verification settings",
  defaultEnabled: true,
  apply(ctx) {
    ctx.provide("turnstile", {
      verify: verifyTurnstileIfEnabled,
      verifyWithConfig: verifyTurnstileWithConfig,
    });
    ctx.on("admin:settings-sections", (sections) => [...sections, turnstileSettingsSection]);
  },
});

export default turnstileServerPlugin;
