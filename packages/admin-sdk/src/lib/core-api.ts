import type {
  AdminSettingsResponse,
  ApplyMigrationsResponseDTO,
  AuthMeResponse,
  AuthTokenResponse,
  HealthResponse,
  LoginInput,
  MigrationStatusDTO,
  PluginOrphanDataDTO,
  PluginPurgePreviewDTO,
  PluginPurgeResultDTO,
  PluginRuntimeInfoDTO,
  SetupInitialAdminInput,
  SetupStatusResponse,
  SiteBootstrapResponse,
  UpdateModulesInput,
  UpdateProfileInput,
  UpdateSiteSettingsInput,
  UpdateThemeInput,
  UserDTO,
} from "@openrin/contracts";
import { clearCache, invalidateCache, patchCache, peekCache } from "./cache.ts";
import { syncDocumentFavicon } from "./favicon.ts";
import { apiRequest, CONFIG_TTL_MS, cachedGet, mutateJson } from "./http.ts";
import { hasLoadedModuleStates, moduleStates, setModuleStates } from "./modules.ts";
import { adminResourceApi } from "./resource-api.ts";
import { clearSecretsInObject, mergeSectionRecords } from "./settings-form.ts";

function patchSettingsAndSiteAfterUpdate(input: UpdateSiteSettingsInput): void {
  patchCache<AdminSettingsResponse>("/api/v1/admin/settings", (prev) => {
    const nextSections = { ...prev.sections };
    if (input.sections) {
      for (const [secId, secInput] of Object.entries(input.sections)) {
        nextSections[secId] = mergeSectionRecords(prev.sections[secId] ?? {}, secInput);
      }
      clearSecretsInObject(nextSections);
    }
    return {
      ...prev,
      ...(input.siteName !== undefined ? { siteName: input.siteName } : {}),
      ...(input.siteDescription !== undefined ? { siteDescription: input.siteDescription } : {}),
      ...(input.siteAvatar !== undefined ? { siteAvatar: input.siteAvatar } : {}),
      ...(input.siteFavicon !== undefined ? { siteFavicon: input.siteFavicon } : {}),
      ...(input.siteFooter !== undefined ? { siteFooter: input.siteFooter } : {}),
      ...(input.pageSize !== undefined ? { pageSize: input.pageSize } : {}),
      ...(input.i18n !== undefined ? { i18n: input.i18n } : {}),
      ...(input.corsOrigins !== undefined ? { corsOrigins: input.corsOrigins } : {}),
      sections: nextSections,
    };
  });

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
    },
  }));
}

export const coreApi = {
  getSetupStatus(): Promise<SetupStatusResponse> {
    return apiRequest<SetupStatusResponse>("/api/v1/setup/status");
  },

  async setupSite(input: Omit<SetupInitialAdminInput, "mode">): Promise<AuthTokenResponse> {
    clearCache();
    return apiRequest<AuthTokenResponse>("/api/v1/setup", {
      method: "POST",
      body: JSON.stringify({ ...input, mode: "cookie" }),
    });
  },

  async login(input: Omit<LoginInput, "mode">): Promise<AuthTokenResponse> {
    clearCache();
    return apiRequest<AuthTokenResponse>("/api/v1/auth/login", {
      method: "POST",
      body: JSON.stringify({ ...input, mode: "cookie" }),
    });
  },

  async logout(): Promise<void> {
    clearCache();
    await apiRequest<{ ok: boolean }>("/api/v1/auth/logout", { method: "POST" });
  },

  getMe(): Promise<AuthMeResponse> {
    return apiRequest<AuthMeResponse>("/api/v1/auth/me");
  },

  updateProfile(input: UpdateProfileInput): Promise<{ user: UserDTO }> {
    return mutateJson("PATCH", "/api/v1/auth/profile", input, ["/api/v1/admin/media"]);
  },

  peekHealth(): HealthResponse | undefined {
    return peekCache<HealthResponse>("/api/v1/health");
  },

  getHealth(force = false): Promise<HealthResponse> {
    return cachedGet("/api/v1/health", force, CONFIG_TTL_MS);
  },

  peekSiteBootstrap(): SiteBootstrapResponse | undefined {
    return peekCache<SiteBootstrapResponse>("/api/v1/site");
  },

  async getSiteBootstrap(force = false): Promise<SiteBootstrapResponse> {
    const res = await cachedGet<SiteBootstrapResponse>("/api/v1/site", force, CONFIG_TTL_MS, true);
    await setModuleStates(res.site.modules).catch(() => {});
    syncDocumentFavicon(res.site.siteFavicon);
    return res;
  },

  async ensureModuleStates(force = false) {
    const cachedSettings = this.peekAdminSettings();
    if (!force && cachedSettings && !hasLoadedModuleStates.value) {
      await setModuleStates(cachedSettings.modules).catch(() => {});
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
    await setModuleStates(res.modules).catch(() => {});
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
    }
    if (input.siteFavicon !== undefined || input.sections !== undefined) {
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

  getPluginRuntime(): Promise<{
    plugins: PluginRuntimeInfoDTO[];
    orphans: PluginOrphanDataDTO[];
  }> {
    return apiRequest<{
      plugins: PluginRuntimeInfoDTO[];
      orphans: PluginOrphanDataDTO[];
    }>("/api/v1/admin/plugins/runtime");
  },

  updatePluginConfig(
    id: string,
    config: Record<string, unknown>,
  ): Promise<{
    ok: boolean;
    pluginId: string;
    config: Record<string, unknown>;
    cacheEpoch: number;
  }> {
    return mutateJson("PUT", `/api/v1/admin/plugins/${encodeURIComponent(id)}/config`, { config }, [
      "/api/v1/admin/plugins/runtime",
      "/api/v1/admin/settings",
    ]);
  },

  getPluginPurgePreview(id: string): Promise<PluginPurgePreviewDTO> {
    return apiRequest<PluginPurgePreviewDTO>(
      `/api/v1/admin/plugins/${encodeURIComponent(id)}/purge-preview`,
    );
  },

  purgePluginData(id: string): Promise<PluginPurgeResultDTO> {
    return mutateJson("DELETE", `/api/v1/admin/plugins/${encodeURIComponent(id)}/data`, undefined, [
      "/api/v1/admin/plugins/runtime",
      "/api/v1/admin/settings",
      "/api/v1/site",
    ]);
  },

  ...adminResourceApi,

  invalidatePluginCaches(): void {
    invalidateCache("/api/v1/admin/settings");
    invalidateCache("/api/v1/site");
    invalidateCache("/api/v1/admin/plugins/runtime");
  },
};
