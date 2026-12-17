import {
  DEFAULT_R2_CACHE_CONFIG,
  normalizeR2CacheConfig,
  type R2CacheConfig,
} from "@openrin/contracts";
import { SETTING_KEYS } from "@openrin/core";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import type { RinEnv } from "@openrin/server";
import { invalidateMetaSettingCaches } from "@openrin/server/meta";
import { createJsonSettingsSection } from "@openrin/server/settings";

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

export const adminConsoleServerPlugin = defineServerPlugin({
  id: "admin-console",
  name: "Admin Console",
  description: "Core admin dashboard, general settings, site mirror, and system notices",
  defaultEnabled: true,
  apply(ctx) {
    ctx.on("admin:settings-sections", (sections) => [...sections, r2CacheSettingsSection]);
  },
});

export default adminConsoleServerPlugin;
