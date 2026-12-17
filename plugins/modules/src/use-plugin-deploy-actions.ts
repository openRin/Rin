import { coreApi, toastApiError } from "@openrin/admin-runtime";
import type { PluginDeployStatusDTO } from "@openrin/contracts";
import { confirmDialog, type RinDropdownMenuItem, toast } from "@openrin/ui";
import { ExternalLink, Trash2 } from "lucide-vue-next";
import { computed, type Ref } from "vue";
import { pluginDeployApi } from "./deploy-api.ts";
import { buildRepoGitHubUrl, isBuiltinPluginSpec } from "./plugin-deploy/helpers.ts";

export function createDeployRunHelpers(deps: {
  t: (key: string, params?: Record<string, string | number>) => string;
  status: Ref<PluginDeployStatusDTO>;
  savingRepos: Ref<boolean>;
  deploying: Ref<boolean>;
  refreshingRun: Ref<boolean>;
  confirmRemoveRepo: (spec: string) => Promise<void>;
  startPollingIfActive: () => void;
  stopPolling: () => void;
  onDeployed: () => void;
}) {
  function getRepoMenuItems(spec: string): RinDropdownMenuItem[] {
    return [
      ...(!isBuiltinPluginSpec(spec)
        ? [
            {
              id: "open",
              label: deps.t("adminPlugins.openRepo"),
              icon: ExternalLink,
              onSelect: () => {
                window.open(buildRepoGitHubUrl(spec), "_blank", "noopener,noreferrer");
              },
            },
          ]
        : []),
      {
        id: "remove",
        label: deps.t("common.delete"),
        icon: Trash2,
        tone: "danger",
        disabled: deps.savingRepos.value,
        onSelect: () => {
          void deps.confirmRemoveRepo(spec);
        },
      },
    ];
  }

  async function handleDeployNow() {
    if (!deps.status.value.app || !deps.status.value.installation) return;
    const ok = await confirmDialog({
      title: deps.t("adminPlugins.deployConfirmTitle"),
      description: deps.t("adminPlugins.deployConfirmDesc", {
        count: deps.status.value.plugins.length,
        branch: deps.status.value.installation.defaultBranch,
        workflow: deps.status.value.installation.workflowFile,
      }),
      confirmLabel: deps.t("adminPlugins.deployNow"),
      cancelLabel: deps.t("common.cancel"),
    });
    if (!ok) return;

    deps.deploying.value = true;
    try {
      deps.status.value = await pluginDeployApi.triggerPluginDeploy();
      toast.success(deps.t("adminPlugins.deployTriggeredToast"));
      deps.startPollingIfActive();
    } catch (err) {
      toastApiError(err, deps.t("common.error"));
    } finally {
      deps.deploying.value = false;
    }
  }

  async function refreshRunStatus(silent = false) {
    if (!silent) deps.refreshingRun.value = true;
    const prevRun = deps.status.value.lastDeploy;
    const prevKey = `${prevRun?.id ?? ""}:${prevRun?.status ?? ""}:${prevRun?.conclusion ?? ""}`;
    try {
      const res = await pluginDeployApi.getPluginDeployRunStatus();
      deps.status.value = { ...deps.status.value, lastDeploy: res.lastDeploy };
      const nextRun = res.lastDeploy;
      const nextKey = `${nextRun?.id ?? ""}:${nextRun?.status ?? ""}:${nextRun?.conclusion ?? ""}`;
      if (nextRun?.status !== "queued" && nextRun?.status !== "in_progress") deps.stopPolling();
      if (
        nextRun?.status === "completed" &&
        nextRun.conclusion === "success" &&
        nextKey !== prevKey
      ) {
        coreApi.invalidatePluginCaches();
        deps.onDeployed();
      } else if (!silent) toast.success(deps.t("adminPlugins.runRefreshedToast"));
    } catch {
      if (!silent) toast.error(deps.t("common.error"));
    } finally {
      deps.refreshingRun.value = false;
    }
  }

  const runStatusMeta = computed(() => {
    const run = deps.status.value.lastDeploy;
    if (!run) return null;
    if (run.status === "completed") {
      return run.conclusion === "success"
        ? { label: deps.t("adminPlugins.runSuccess"), tone: "success" as const }
        : { label: deps.t("adminPlugins.runFailure"), tone: "danger" as const };
    }
    if (run.status === "in_progress") {
      return { label: deps.t("adminPlugins.runInProgress"), tone: "accent" as const };
    }
    return { label: deps.t("adminPlugins.runQueued"), tone: "warning" as const };
  });

  return { getRepoMenuItems, handleDeployNow, refreshRunStatus, runStatusMeta };
}
