import type {
  AnalyticsCompactResponseDTO,
  AnalyticsGranularity,
  AnalyticsGroupBy,
  AnalyticsOverviewDTO,
  AnalyticsTimeseriesResponseDTO,
  CreateGitHubAppManifestInput,
  ImportMarkdownInput,
  ImportResultDTO,
  ImportWordPressInput,
  PluginDeployRunDTO,
  PluginDeployStatusDTO,
  PluginOrphanDataDTO,
  PluginPurgePreviewDTO,
  PluginPurgeResultDTO,
  PluginRuntimeInfoDTO,
  SelectPluginTargetInput,
  SupportedLocale,
} from "@openrin/contracts";
import type { ResourceUiManifest } from "@openrin/edge-core/resources";
import { invalidateCache, patchCache, peekCache, setCache } from "../cache.ts";
import { apiRequest, cachedGet, mutateJson } from "./http.ts";

export const systemApi = {
  // Analytics
  peekAnalyticsOverview(): AnalyticsOverviewDTO | undefined {
    return peekCache<AnalyticsOverviewDTO>("/api/v1/admin/analytics/overview");
  },

  getAnalyticsOverview(force = false): Promise<AnalyticsOverviewDTO> {
    return cachedGet("/api/v1/admin/analytics/overview", force);
  },

  async getAnalyticsTimeseries(params: {
    startAt: number;
    endAt: number;
    granularity: AnalyticsGranularity;
    groupBy: AnalyticsGroupBy;
  }): Promise<AnalyticsTimeseriesResponseDTO> {
    const query = new URLSearchParams({
      startAt: String(params.startAt),
      endAt: String(params.endAt),
      granularity: params.granularity,
      groupBy: params.groupBy,
    });
    return apiRequest<AnalyticsTimeseriesResponseDTO>(
      `/api/v1/plugins/analytics-insights/timeseries?${query.toString()}`,
    );
  },

  async compactAnalyticsStorage(): Promise<AnalyticsCompactResponseDTO> {
    return apiRequest<AnalyticsCompactResponseDTO>("/api/v1/plugins/analytics-insights/compact", {
      method: "POST",
    });
  },

  // Importer
  importMarkdown(input: ImportMarkdownInput): Promise<ImportResultDTO> {
    return mutateJson("POST", "/api/v1/admin/import/markdown", input, [
      "/api/v1/admin/entries",
      "/api/v1/admin/analytics/overview",
    ]);
  },

  importWordPress(input: ImportWordPressInput): Promise<ImportResultDTO> {
    return mutateJson("POST", "/api/v1/admin/import/wordpress", input, [
      "/api/v1/admin/entries",
      "/api/v1/admin/analytics/overview",
    ]);
  },

  exportBackupUrl: "/api/v1/admin/import/export",

  async importRinArchive(
    file: File,
    locale?: SupportedLocale,
    options?: {
      includeEntries?: boolean;
      includeMoments?: boolean;
      includeFriends?: boolean;
      includeComments?: boolean;
    },
  ): Promise<ImportResultDTO> {
    const form = new FormData();
    form.append("file", file);
    if (locale) {
      form.append("locale", locale);
    }
    if (options) {
      if (options.includeEntries !== undefined) {
        form.append("includeEntries", String(options.includeEntries));
      }
      if (options.includeMoments !== undefined) {
        form.append("includeMoments", String(options.includeMoments));
      }
      if (options.includeFriends !== undefined) {
        form.append("includeFriends", String(options.includeFriends));
      }
      if (options.includeComments !== undefined) {
        form.append("includeComments", String(options.includeComments));
      }
    }
    const res = await apiRequest<ImportResultDTO>("/api/v1/admin/import/rin-archive", {
      method: "POST",
      body: form,
    });
    invalidateCache("/api/v1/admin/entries");
    invalidateCache("/api/v1/moments");
    invalidateCache("/api/v1/admin/friends");
    invalidateCache("/api/v1/admin/comments");
    invalidateCache("/api/v1/admin/media");
    invalidateCache("/api/v1/admin/analytics/overview");
    return res;
  },

  // GitHub App & Plugin Deploy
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

  // Plugin Runtime, Config & Purge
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

  // Declarative Resources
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
};
