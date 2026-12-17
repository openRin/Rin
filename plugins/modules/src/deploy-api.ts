import {
  apiRequest,
  cachedGet,
  mutateJson,
  patchCache,
  peekCache,
  setCache,
} from "@openrin/admin-runtime";
import type {
  CreateGitHubAppManifestInput,
  PluginDeployRunDTO,
  PluginDeployStatusDTO,
  SelectPluginTargetInput,
} from "@openrin/contracts";

export const pluginDeployApi = {
  peekPluginDeployStatus(): PluginDeployStatusDTO | undefined {
    return peekCache<PluginDeployStatusDTO>("/api/v1/admin/plugins/status");
  },

  async getPluginDeployStatus(
    refresh = false,
    repo?: string,
    force = false,
  ): Promise<PluginDeployStatusDTO> {
    if (!refresh && !repo) {
      return cachedGet<PluginDeployStatusDTO>("/api/v1/admin/plugins/status", force);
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
};
