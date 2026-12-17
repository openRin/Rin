import { SETTING_KEYS } from "@openrin/core";
import { type AdminSettingsSection, defineServerPlugin } from "@openrin/plugin-kernel/server";
import type { StoredTurnstilePublic } from "@openrin/server/turnstile";
import { safeJsonParse } from "@openrin/server/utils";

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
    ctx.on("admin:settings-sections", (sections) => [...sections, turnstileSettingsSection]);
  },
});

export default turnstileServerPlugin;
