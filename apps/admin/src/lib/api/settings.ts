import type {
  AdminSettingsResponse,
  ApplyMigrationsResponseDTO,
  MigrationStatusDTO,
  MirrorStatusDTO,
  MirrorSyncResponseDTO,
  SiteBootstrapResponse,
  UpdateModulesInput,
  UpdateSiteSettingsInput,
  UpdateThemeInput,
} from "@openrin/contracts";
import { invalidateCache, patchCache, peekCache } from "../cache.ts";
import { syncDocumentFavicon } from "../favicon.ts";
import { hasLoadedModuleStates, moduleStates, setModuleStates } from "../modules.ts";
import { apiRequest, CONFIG_TTL_MS, cachedGet, mutateJson } from "./http.ts";

function patchSettingsAndSiteAfterUpdate(input: UpdateSiteSettingsInput): void {
  patchCache<AdminSettingsResponse>("/api/v1/admin/settings", (prev) => ({
    ...prev,
    ...(input.siteName !== undefined ? { siteName: input.siteName } : {}),
    ...(input.siteDescription !== undefined ? { siteDescription: input.siteDescription } : {}),
    ...(input.siteAvatar !== undefined ? { siteAvatar: input.siteAvatar } : {}),
    ...(input.siteFavicon !== undefined ? { siteFavicon: input.siteFavicon } : {}),
    ...(input.siteFooter !== undefined ? { siteFooter: input.siteFooter } : {}),
    ...(input.pageSize !== undefined ? { pageSize: input.pageSize } : {}),
    ...(input.i18n !== undefined ? { i18n: input.i18n } : {}),
    ...(input.corsOrigins !== undefined ? { corsOrigins: input.corsOrigins } : {}),
    ...(input.oauth?.github
      ? {
          oauth: {
            github: {
              enabled: input.oauth.github.enabled,
              clientId: input.oauth.github.clientId,
              hasClientSecret:
                Boolean(input.oauth.github.clientSecret) || prev.oauth.github.hasClientSecret,
            },
          },
        }
      : {}),
    ...(input.storage
      ? {
          storage: {
            ...prev.storage,
            s3Endpoint: input.storage.s3Endpoint,
            s3Bucket: input.storage.s3Bucket,
            s3Region: input.storage.s3Region,
            s3AccessHost: input.storage.s3AccessHost,
            s3AccessKeyId: input.storage.s3AccessKeyId,
            s3ForcePathStyle: input.storage.s3ForcePathStyle ?? prev.storage.s3ForcePathStyle,
            s3Folder: input.storage.s3Folder ?? prev.storage.s3Folder,
            hasSecretKey: Boolean(input.storage.s3SecretAccessKey) || prev.storage.hasSecretKey,
          },
        }
      : {}),
    ...(input.ai
      ? {
          ai: {
            ...prev.ai,
            apiUrl: input.ai.apiUrl,
            model: input.ai.model,
            workersAiModel: input.ai.workersAiModel ?? prev.ai.workersAiModel,
            prompt: input.ai.prompt,
            hasApiKey: Boolean(input.ai.apiKey) || prev.ai.hasApiKey,
          },
        }
      : {}),
    ...(input.webhook
      ? {
          webhook: {
            url: input.webhook.url,
            hasSecret: Boolean(input.webhook.secret) || prev.webhook.hasSecret,
          },
        }
      : {}),
    ...(input.comments ? { comments: { ...prev.comments, ...input.comments } } : {}),
    ...(input.friends ? { friends: { ...prev.friends, ...input.friends } } : {}),
    ...(input.turnstile
      ? {
          turnstile: {
            enabled: input.turnstile.enabled,
            siteKey: input.turnstile.siteKey,
            hasSecretKey: Boolean(input.turnstile.secretKey) || prev.turnstile.hasSecretKey,
          },
        }
      : {}),
  }));

  patchCache<SiteBootstrapResponse>("/api/v1/site", (prev) => ({
    ...prev,
    site: {
      ...prev.site,
      ...(input.siteName !== undefined ? { siteName: input.siteName } : {}),
      ...(input.siteDescription !== undefined ? { siteDescription: input.siteDescription } : {}),
      ...(input.siteAvatar !== undefined ? { siteAvatar: input.siteAvatar } : {}),
      ...(input.siteFavicon !== undefined ? { siteFavicon: input.siteFavicon } : {}),
      ...(input.pageSize !== undefined ? { pageSize: input.pageSize } : {}),
      ...(input.i18n !== undefined ? { i18n: input.i18n } : {}),
      ...(input.turnstile
        ? { turnstileSiteKey: input.turnstile.enabled ? input.turnstile.siteKey : "" }
        : {}),
    },
  }));
}

export const settingsApi = {
  peekSiteBootstrap(): SiteBootstrapResponse | undefined {
    return peekCache<SiteBootstrapResponse>("/api/v1/site");
  },

  async getSiteBootstrap(force = false): Promise<SiteBootstrapResponse> {
    const res = await cachedGet<SiteBootstrapResponse>("/api/v1/site", force, CONFIG_TTL_MS, true);
    setModuleStates(res.site.modules);
    syncDocumentFavicon(res.site.siteFavicon);
    return res;
  },

  async ensureModuleStates(force = false) {
    const cachedSettings = this.peekAdminSettings();
    if (!force && cachedSettings && !hasLoadedModuleStates.value) {
      setModuleStates(cachedSettings.modules);
    }
    if (!force && hasLoadedModuleStates.value) {
      return moduleStates.value;
    }
    await this.getSiteBootstrap(force);
    return moduleStates.value;
  },

  peekAdminSettings(): AdminSettingsResponse | undefined {
    return peekCache<AdminSettingsResponse>("/api/v1/admin/settings");
  },

  async getAdminSettings(force = false): Promise<AdminSettingsResponse> {
    const res = await cachedGet<AdminSettingsResponse>(
      "/api/v1/admin/settings",
      force,
      CONFIG_TTL_MS,
      true,
    );
    setModuleStates(res.modules);
    if (!res.siteFavicon.trim()) {
      syncDocumentFavicon("");
    } else if (!this.peekSiteBootstrap()?.site.siteFavicon?.trim()) {
      syncDocumentFavicon(res.siteFavicon);
    }
    return res;
  },

  async updateSiteSettings(
    input: UpdateSiteSettingsInput,
  ): Promise<{ ok: boolean; cacheEpoch: number }> {
    const res = await mutateJson<{ ok: boolean; cacheEpoch: number }>(
      "PATCH",
      "/api/v1/admin/settings",
      input,
      ["/api/v1/admin/media"],
    );
    patchSettingsAndSiteAfterUpdate(input);
    if (input.siteFavicon !== undefined) {
      syncDocumentFavicon(input.siteFavicon, true);
      invalidateCache("/api/v1/site");
    }
    return res;
  },

  async updateModules(input: UpdateModulesInput): Promise<{ ok: boolean; cacheEpoch: number }> {
    const res = await mutateJson<{ ok: boolean; cacheEpoch: number }>(
      "PATCH",
      "/api/v1/admin/modules",
      input,
    );
    setModuleStates(input.modules);
    patchCache<AdminSettingsResponse>("/api/v1/admin/settings", (prev) => ({
      ...prev,
      modules: { ...prev.modules, ...input.modules },
    }));
    patchCache<SiteBootstrapResponse>("/api/v1/site", (prev) => ({
      ...prev,
      site: {
        ...prev.site,
        modules: { ...prev.site.modules, ...input.modules },
      },
    }));
    return res;
  },

  async updateTheme(input: UpdateThemeInput): Promise<{ ok: boolean; activeThemeId: string }> {
    const res = await mutateJson<{ ok: boolean; activeThemeId: string }>(
      "PATCH",
      "/api/v1/admin/theme",
      input,
    );
    patchCache<AdminSettingsResponse>("/api/v1/admin/settings", (prev) => ({
      ...prev,
      activeThemeId: res.activeThemeId,
      ...(input.themeSettings ? { themeSettings: input.themeSettings } : {}),
    }));
    patchCache<SiteBootstrapResponse>("/api/v1/site", (prev) => ({
      ...prev,
      site: {
        ...prev.site,
        activeThemeId: res.activeThemeId,
        ...(input.themeSettings ? { themeSettings: input.themeSettings } : {}),
      },
    }));
    return res;
  },

  getMigrationStatus(): Promise<MigrationStatusDTO> {
    return apiRequest<MigrationStatusDTO>("/api/v1/admin/migrations");
  },

  async applyMigrations(): Promise<ApplyMigrationsResponseDTO> {
    const res = await mutateJson<ApplyMigrationsResponseDTO>(
      "POST",
      "/api/v1/admin/migrations/apply",
    );
    invalidateCache("/api/v1/admin/settings");
    invalidateCache("/api/v1/site");
    return res;
  },

  getMirrorStatus(): Promise<MirrorStatusDTO> {
    return apiRequest<MirrorStatusDTO>("/api/v1/admin/mirror/status");
  },

  syncMirror(options?: { background?: boolean }): Promise<MirrorSyncResponseDTO> {
    const query = options?.background ? "?background=1" : "";
    return mutateJson<MirrorSyncResponseDTO>("POST", `/api/v1/admin/mirror/sync${query}`);
  },
};
