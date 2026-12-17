import { coreApi, toastApiError, useAdminI18n, usePolling } from "@openrin/admin-runtime";
import type { PluginDeployStatusDTO } from "@openrin/contracts";
import { confirmDialog, type RinDropdownMenuItem, toast } from "@openrin/ui";
import { ExternalLink, Settings2, Unplug } from "lucide-vue-next";
import { computed, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { pluginDeployApi } from "./deploy-api.ts";
import { submitManifestForm } from "./plugin-deploy/helpers.ts";
import { createDeployRunHelpers } from "./use-plugin-deploy-actions.ts";

export function usePluginDeploy(onEmit: {
  deployed: () => void;
  statusChange: (status: PluginDeployStatusDTO) => void;
}) {
  const { t } = useAdminI18n();
  const route = useRoute();
  const router = useRouter();

  const cachedStatus = pluginDeployApi.peekPluginDeployStatus();
  const hasLoaded = ref(Boolean(cachedStatus));
  const status = ref<PluginDeployStatusDTO>(
    cachedStatus ?? {
      app: null,
      installation: null,
      plugins: [],
      hasPendingChanges: false,
      lastDeploy: null,
    },
  );

  watch(
    status,
    (next) => {
      onEmit.statusChange(next);
    },
    { immediate: true },
  );

  const creatingApp = ref(false);
  const syncingInstall = ref(false);
  const savingRepos = ref(false);
  const deploying = ref(false);
  const refreshingRun = ref(false);
  const refreshingRepos = ref(false);

  const customDialogOpen = ref(false);
  const targetDialogOpen = ref(false);
  const addRepoDialogOpen = ref(false);

  const { start: startDeployPoll, stop: stopPolling } = usePolling(
    () => refreshRunStatus(true),
    5000,
  );

  function startPollingIfActive() {
    stopPolling();
    const st = status.value.lastDeploy?.status;
    if (st === "queued" || st === "in_progress") startDeployPoll();
  }

  async function loadStatus(refresh = false, showToast = false, force = false) {
    if (showToast) refreshingRepos.value = true;
    try {
      status.value = await pluginDeployApi.getPluginDeployStatus(
        refresh,
        undefined,
        force || showToast,
      );
      startPollingIfActive();
      if (showToast) {
        if (status.value.pluginsSyncError) {
          toast.error(t("adminPlugins.syncErrorHint", { error: status.value.pluginsSyncError }));
        } else {
          toast.success(
            t("adminPlugins.reposRefreshedToast", { count: status.value.plugins.length }),
          );
        }
      }
    } catch (err) {
      if (refresh || showToast) toastApiError(err, t("common.error"));
    } finally {
      hasLoaded.value = true;
      refreshingRepos.value = false;
    }
  }

  onMounted(async () => {
    const ghAppQuery = route.query.gh_app;
    if (ghAppQuery === "created") {
      toast.success(t("adminPlugins.appCreatedToast"));
      void router.replace({ query: { ...route.query, gh_app: undefined } });
    } else if (ghAppQuery === "installed") {
      toast.success(t("adminPlugins.appInstalledToast"));
      void router.replace({ query: { ...route.query, gh_app: undefined } });
    }
    await loadStatus(ghAppQuery === "installed", false, true);
  });

  async function handleCreateApp(appName?: string, org?: string) {
    creatingApp.value = true;
    try {
      const res = await pluginDeployApi.createGitHubAppManifest({
        ...(appName?.trim() ? { appName: appName.trim() } : {}),
        ...(org?.trim() ? { org: org.trim() } : {}),
      });
      customDialogOpen.value = false;
      submitManifestForm(res.actionUrl, res.manifestJson);
    } catch (err) {
      toastApiError(err, t("common.error"));
      creatingApp.value = false;
    }
  }

  function openInstallUrl() {
    if (!status.value.app?.installUrl) return;
    window.location.href = status.value.app.installUrl;
  }

  async function handleSyncInstallation() {
    syncingInstall.value = true;
    try {
      status.value = await pluginDeployApi.syncGitHubAppInstallations();
      toast.success(t("adminPlugins.syncedToast"));
    } catch (err) {
      toastApiError(err, t("common.error"));
    } finally {
      syncingInstall.value = false;
    }
  }

  async function openTargetDialog() {
    await loadStatus(true);
    targetDialogOpen.value = true;
  }

  async function confirmDisconnect() {
    const ok = await confirmDialog({
      title: t("adminPlugins.disconnectTitle"),
      description: t("adminPlugins.disconnectDesc"),
      confirmLabel: t("adminPlugins.disconnect"),
      cancelLabel: t("common.cancel"),
      tone: "danger",
    });
    if (!ok) return;
    try {
      status.value = await pluginDeployApi.disconnectGitHubApp();
      stopPolling();
      toast.success(t("adminPlugins.disconnectedToast"));
    } catch (err) {
      toastApiError(err, t("common.error"));
    }
  }

  const appMenuItems = computed<RinDropdownMenuItem[]>(() => [
    ...(status.value.installation
      ? [
          {
            id: "target",
            label: t("adminPlugins.changeTarget"),
            icon: Settings2,
            onSelect: () => {
              void openTargetDialog();
            },
          },
          {
            id: "reinstall",
            label: t("adminPlugins.installOneClick"),
            icon: ExternalLink,
            onSelect: openInstallUrl,
          },
        ]
      : []),
    {
      id: "disconnect",
      label: t("adminPlugins.disconnect"),
      icon: Unplug,
      tone: "danger",
      onSelect: () => {
        void confirmDisconnect();
      },
    },
  ]);

  async function confirmRemoveRepo(spec: string) {
    const ok = await confirmDialog({
      title: t("adminPlugins.removeRepoTitle"),
      description: t("adminPlugins.removeRepoDesc", { repo: spec }),
      confirmLabel: t("common.delete"),
      cancelLabel: t("common.cancel"),
      tone: "danger",
    });
    if (!ok) return;
    savingRepos.value = true;
    try {
      status.value = await pluginDeployApi.savePluginRepos(
        status.value.plugins.filter((item) => item !== spec),
      );
      toast.success(t("adminPlugins.repoRemovedFromEnvToast"));
    } catch (err) {
      toastApiError(err, t("common.error"));
    } finally {
      savingRepos.value = false;
    }
  }

  const { getRepoMenuItems, handleDeployNow, refreshRunStatus, runStatusMeta } =
    createDeployRunHelpers({
      t,
      status,
      savingRepos,
      deploying,
      refreshingRun,
      confirmRemoveRepo,
      startPollingIfActive,
      stopPolling,
      onDeployed: onEmit.deployed,
    });

  return {
    t,
    hasLoaded,
    status,
    creatingApp,
    syncingInstall,
    deploying,
    refreshingRun,
    refreshingRepos,
    customDialogOpen,
    targetDialogOpen,
    addRepoDialogOpen,
    loadStatus,
    handleCreateApp,
    openInstallUrl,
    handleSyncInstallation,
    openTargetDialog,
    confirmDisconnect,
    appMenuItems,
    getRepoMenuItems,
    handleDeployNow,
    refreshRunStatus,
    runStatusMeta,
  };
}
