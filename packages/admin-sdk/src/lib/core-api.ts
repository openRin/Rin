import type {
  AdminSettingsResponse,
  ApplyMigrationsResponseDTO,
  AuthMeResponse,
  AuthTokenResponse,
  CreateGitHubAppManifestInput,
  HealthResponse,
  LoginInput,
  MigrationStatusDTO,
  MirrorStatusDTO,
  MirrorSyncResponseDTO,
  PluginDeployRunDTO,
  PluginDeployStatusDTO,
  PluginOrphanDataDTO,
  PluginPurgePreviewDTO,
  PluginPurgeResultDTO,
  PluginRuntimeInfoDTO,
  SelectPluginTargetInput,
  SetupInitialAdminInput,
  SetupStatusResponse,
  SiteBootstrapResponse,
  StaleRendersResponse,
  UpdateModulesInput,
  UpdateProfileInput,
  UpdateSiteSettingsInput,
  UpdateThemeInput,
  UserDTO,
} from "@openrin/contracts";
import type { ResourceUiManifest } from "@openrin/edge-core/resources";
import { clearCache, invalidateCache, patchCache, peekCache, setCache } from "./cache.ts";
import { syncDocumentFavicon } from "./favicon.ts";
import { apiRequest, CONFIG_TTL_MS, cachedGet, mutateJson } from "./http.ts";
import { hasLoadedModuleStates, moduleStates, setModuleStates } from "./modules.ts";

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

  peekPluginDeployStatus(): PluginDeployStatusDTO | undefined {
    return peekCache<PluginDeployStatusDTO>("/api/v1/admin/plugins/status");
  },

  async getPluginDeployStatus(refresh = false, repo?: string): Promise<PluginDeployStatusDTO> {
    if (!refresh && !repo) {
      return cachedGet<PluginDeployStatusDTO>("/api/v1/admin/plugins/status", false);
    }
    const params = new URLSearchParams();
    if (refresh) params.set("refresh", "1");
    if (repo) params.set("repo", repo);
    const qs = params.toString();
    const res = await apiRequest<PluginDeployStatusDTO>(
      `/api/v1/admin/plugins/status${qs ? `?${qs}` : ""}`,
    );
    if (!repo) {
      setCache("/api/v1/admin/plugins/status", res);
    }
    return res;
  },

  createGitHubAppManifest(
    input: CreateGitHubAppManifestInput = {},
  ): Promise<{ actionUrl: string; manifestJson: string; state: string }> {
    return mutateJson("POST", "/api/v1/admin/plugins/github-app/manifest", input);
  },

  async syncGitHubAppInstallations(): Promise<PluginDeployStatusDTO> {
    const res = await mutateJson<PluginDeployStatusDTO>(
      "POST",
      "/api/v1/admin/plugins/github-app/sync-installations",
    );
    setCache("/api/v1/admin/plugins/status", res);
    return res;
  },

  async updatePluginDeployTarget(input: SelectPluginTargetInput): Promise<PluginDeployStatusDTO> {
    const res = await mutateJson<PluginDeployStatusDTO>(
      "PATCH",
      "/api/v1/admin/plugins/target",
      input,
    );
    setCache("/api/v1/admin/plugins/status", res);
    return res;
  },

  async savePluginRepos(plugins: string[]): Promise<PluginDeployStatusDTO> {
    const res = await mutateJson<PluginDeployStatusDTO>("PUT", "/api/v1/admin/plugins/repos", {
      plugins,
    });
    setCache("/api/v1/admin/plugins/status", res);
    return res;
  },

  async triggerPluginDeploy(): Promise<PluginDeployStatusDTO> {
    const res = await mutateJson<PluginDeployStatusDTO>("POST", "/api/v1/admin/plugins/deploy");
    setCache("/api/v1/admin/plugins/status", res);
    return res;
  },

  async getPluginDeployRunStatus(): Promise<{ lastDeploy: PluginDeployRunDTO | null }> {
    const res = await apiRequest<{ lastDeploy: PluginDeployRunDTO | null }>(
      "/api/v1/admin/plugins/deploy-status",
    );
    patchCache<PluginDeployStatusDTO>("/api/v1/admin/plugins/status", (prev) => ({
      ...prev,
      lastDeploy: res.lastDeploy,
    }));
    return res;
  },

  async disconnectGitHubApp(): Promise<PluginDeployStatusDTO> {
    const res = await mutateJson<PluginDeployStatusDTO>(
      "DELETE",
      "/api/v1/admin/plugins/github-app",
    );
    setCache("/api/v1/admin/plugins/status", res);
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

  getAdminResourcesManifest(): Promise<{ resources: ResourceUiManifest[] }> {
    return apiRequest<{ resources: ResourceUiManifest[] }>("/api/v1/admin/resources/manifest");
  },

  listAdminResource(
    pluginId: string,
    resourceId: string,
    params: {
      page?: number;
      pageSize?: number;
      q?: string;
      sort?: string;
      dir?: "asc" | "desc";
      filters?: Record<string, string>;
    } = {},
  ): Promise<{ items: Record<string, unknown>[]; total: number; page: number; pageSize: number }> {
    const qs = new URLSearchParams();
    if (params.page) qs.set("page", String(params.page));
    if (params.pageSize) qs.set("pageSize", String(params.pageSize));
    if (params.q) qs.set("q", params.q);
    if (params.sort) qs.set("sort", params.sort);
    if (params.dir) qs.set("dir", params.dir);
    for (const [k, v] of Object.entries(params.filters ?? {})) {
      if (v !== "") qs.set(`filter[${k}]`, v);
    }
    const query = qs.toString();
    return apiRequest(
      `/api/v1/admin/resources/${encodeURIComponent(pluginId)}/${encodeURIComponent(resourceId)}${query ? `?${query}` : ""}`,
    );
  },

  createAdminResource(
    pluginId: string,
    resourceId: string,
    body: Record<string, unknown>,
  ): Promise<{ item: Record<string, unknown> }> {
    return mutateJson(
      "POST",
      `/api/v1/admin/resources/${encodeURIComponent(pluginId)}/${encodeURIComponent(resourceId)}`,
      body,
    );
  },

  updateAdminResource(
    pluginId: string,
    resourceId: string,
    rowId: string,
    body: Record<string, unknown>,
  ): Promise<{ item: Record<string, unknown> }> {
    return mutateJson(
      "PATCH",
      `/api/v1/admin/resources/${encodeURIComponent(pluginId)}/${encodeURIComponent(resourceId)}/${encodeURIComponent(rowId)}`,
      body,
    );
  },

  deleteAdminResource(
    pluginId: string,
    resourceId: string,
    rowId: string,
  ): Promise<{ ok: boolean }> {
    return mutateJson(
      "DELETE",
      `/api/v1/admin/resources/${encodeURIComponent(pluginId)}/${encodeURIComponent(resourceId)}/${encodeURIComponent(rowId)}`,
    );
  },

  runAdminResourceAction(
    pluginId: string,
    resourceId: string,
    actionId: string,
    ids: string[],
  ): Promise<{ ok: boolean; updated?: number; message?: string }> {
    return mutateJson(
      "POST",
      `/api/v1/admin/resources/${encodeURIComponent(pluginId)}/${encodeURIComponent(resourceId)}/actions/${encodeURIComponent(actionId)}`,
      { ids },
    );
  },

  invalidatePluginCaches(): void {
    invalidateCache("/api/v1/admin/settings");
    invalidateCache("/api/v1/site");
    invalidateCache("/api/v1/admin/plugins/runtime");
  },

  listStaleRenders(
    targetVersion?: number,
    options?: { summaryOnly?: boolean },
  ): Promise<StaleRendersResponse> {
    const params = new URLSearchParams();
    if (targetVersion) params.set("targetVersion", String(targetVersion));
    if (options?.summaryOnly) params.set("summaryOnly", "1");
    const qs = params.toString();
    return apiRequest<StaleRendersResponse>(
      `/api/v1/admin/entries/stale-renders${qs ? `?${qs}` : ""}`,
    );
  },
};
