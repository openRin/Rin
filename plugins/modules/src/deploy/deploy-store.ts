import type {
  PluginDeployAppDTO,
  PluginDeployInstallationDTO,
  PluginDeployRepoOptionDTO,
  PluginDeployRunDTO,
  PluginDeployStatusDTO,
  PluginDeployWorkflowOptionDTO,
} from "@openrin/contracts";
import { readSetting, SETTING_KEYS, upsertSiteSetting } from "@openrin/core";
import {
  createInstallationAccessToken,
  listInstallationRepositories,
  listRepositoryBranches,
  listRepositoryWorkflows,
  pickDefaultDeployBranch,
  pickDefaultDeployWorkflow,
} from "./github-app.ts";

export interface StoredGitHubApp extends PluginDeployAppDTO {
  privateKeyPem: string;
}

export interface StoredPluginDeployConfig {
  app: StoredGitHubApp | null;
  installation: PluginDeployInstallationDTO | null;
  pendingDeploy: boolean;
  lastDeploy: PluginDeployRunDTO | null;
}

export const DEFAULT_DEPLOY_CONFIG: StoredPluginDeployConfig = {
  app: null,
  installation: null,
  pendingDeploy: false,
  lastDeploy: null,
};

export function toPublicStatus(
  cfg: StoredPluginDeployConfig,
  plugins: string[],
  extras?: {
    pluginsSyncError?: string | null;
    availableRepos?: PluginDeployRepoOptionDTO[];
    availableBranches?: string[];
    availableWorkflows?: PluginDeployWorkflowOptionDTO[];
  },
): PluginDeployStatusDTO {
  const app: PluginDeployAppDTO | null = cfg.app
    ? {
        id: cfg.app.id,
        slug: cfg.app.slug,
        name: cfg.app.name,
        htmlUrl: cfg.app.htmlUrl,
        installUrl: cfg.app.installUrl,
        createdAt: cfg.app.createdAt,
      }
    : null;

  return {
    app,
    installation: cfg.installation,
    plugins,
    hasPendingChanges: Boolean(cfg.app && cfg.installation?.repoFullName && cfg.pendingDeploy),
    lastDeploy: cfg.lastDeploy,
    ...extras,
  };
}

export function normalizeStoredDeployConfig(
  stored: Partial<StoredPluginDeployConfig> | null | undefined,
): StoredPluginDeployConfig {
  return {
    app: stored?.app ?? null,
    installation: stored?.installation ?? null,
    pendingDeploy: Boolean(stored?.pendingDeploy),
    lastDeploy: stored?.lastDeploy ?? null,
  };
}

export async function readDeployConfig(db: D1Database): Promise<StoredPluginDeployConfig> {
  const stored = await readSetting<Partial<StoredPluginDeployConfig>>(
    db,
    SETTING_KEYS.PLUGIN_DEPLOY_CONFIG,
    {},
  );
  return normalizeStoredDeployConfig(stored);
}

export async function saveDeployConfig(
  db: D1Database,
  cfg: StoredPluginDeployConfig,
): Promise<void> {
  await upsertSiteSetting(db, SETTING_KEYS.PLUGIN_DEPLOY_CONFIG, cfg, false);
}

export async function resolveInstallationBinding(
  app: StoredGitHubApp,
  installationId: number,
  account?: { login: string; avatarUrl?: string },
  existing?: PluginDeployInstallationDTO | null,
): Promise<{
  installation: PluginDeployInstallationDTO;
  repos: PluginDeployRepoOptionDTO[];
  branches: string[];
  workflows: PluginDeployWorkflowOptionDTO[];
}> {
  const token = await createInstallationAccessToken(app.id, app.privateKeyPem, installationId);
  const repos = await listInstallationRepositories(token);
  const matchedRepo = existing
    ? repos.find((r) => r.fullName === existing.repoFullName)
    : undefined;
  const chosenRepo = matchedRepo ?? repos[0];
  const repoFullName = chosenRepo?.fullName ?? existing?.repoFullName ?? "";
  const repoDefaultBranch = chosenRepo?.defaultBranch ?? existing?.defaultBranch ?? "main";

  const [workflows, branches] = repoFullName
    ? await Promise.all([
        listRepositoryWorkflows(token, repoFullName),
        listRepositoryBranches(token, repoFullName).catch(() => []),
      ])
    : [[] as PluginDeployWorkflowOptionDTO[], [] as string[]];
  const existingWorkflowValid =
    existing?.workflowFile && workflows.some((w) => w.fileName === existing.workflowFile);
  const workflowFile = existingWorkflowValid
    ? existing!.workflowFile
    : pickDefaultDeployWorkflow(workflows);
  const keepExistingBranch =
    matchedRepo &&
    existing?.defaultBranch &&
    (branches.length === 0 || branches.includes(existing.defaultBranch));
  const defaultBranch = keepExistingBranch
    ? existing!.defaultBranch
    : pickDefaultDeployBranch(workflowFile, repoDefaultBranch, branches);

  return {
    installation: {
      id: installationId,
      accountLogin:
        account?.login || existing?.accountLogin || repoFullName.split("/")[0] || "github",
      accountAvatarUrl: account?.avatarUrl ?? existing?.accountAvatarUrl,
      repoFullName,
      defaultBranch,
      workflowFile,
      installedAt: existing?.installedAt ?? new Date().toISOString(),
    },
    repos,
    branches,
    workflows,
  };
}
