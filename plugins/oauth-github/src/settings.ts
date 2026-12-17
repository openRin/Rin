import { SETTING_KEYS } from "@openrin/core";
import type { RinEnv } from "@openrin/server";
import { createJsonSettingsSection } from "@openrin/server/host-settings-sections";
import { invalidateOAuthConfigCache, type StoredGitHubOAuthConfig } from "./oauth-cache.ts";

export const DEFAULT_OAUTH_GITHUB: StoredGitHubOAuthConfig = {
  enabled: false,
  clientId: "",
  clientSecret: "",
};

const githubOAuthSection = createJsonSettingsSection<StoredGitHubOAuthConfig>({
  id: "oauth",
  key: SETTING_KEYS.OAUTH_GITHUB,
  defaults: DEFAULT_OAUTH_GITHUB,
  secretField: "clientSecret",
  toAdmin(stored) {
    return {
      github: {
        enabled: stored.enabled,
        clientId: stored.clientId,
        hasClientSecret: Boolean(stored.clientSecret),
      },
    };
  },
  fromInput(input) {
    const gh = (input.github as Record<string, unknown> | undefined) ?? {};
    return {
      enabled: Boolean(gh.enabled),
      clientId: String(gh.clientId ?? "").trim(),
      clientSecret: String(gh.clientSecret ?? "").trim(),
    };
  },
  afterWrite({ env }) {
    invalidateOAuthConfigCache((env as unknown as RinEnv).DB);
  },
});

export const oauthSettingsSection = githubOAuthSection;
