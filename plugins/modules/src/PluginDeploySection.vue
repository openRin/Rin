<script setup lang="ts">
import {
  AdminSkeleton,
  coreApi,
  toastApiError,
  useAdminI18n,
  usePolling,
} from "@openrin/admin-sdk";
import type { PluginDeployStatusDTO } from "@openrin/contracts";
import {
  confirmDialog,
  RinBadge,
  RinButton,
  RinCallout,
  RinColumn,
  RinDropdownMenu,
  type RinDropdownMenuItem,
  RinEmptyState,
  RinRow,
  toast,
} from "@openrin/ui";
import {
  ExternalLink,
  GitBranch,
  Github,
  Package,
  Plus,
  Puzzle,
  RefreshCw,
  Rocket,
  Settings2,
  Trash2,
  Unplug,
} from "lucide-vue-next";
import { computed, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { pluginDeployApi } from "./deploy-api.ts";
import AddPluginRepoDialog from "./plugin-deploy/AddPluginRepoDialog.vue";
import DeployTargetDialog from "./plugin-deploy/DeployTargetDialog.vue";
import GitHubAppCreateDialog from "./plugin-deploy/GitHubAppCreateDialog.vue";
import {
  buildRepoGitHubUrl,
  isBuiltinPluginSpec,
  splitRepoSpec,
  submitManifestForm,
} from "./plugin-deploy/helpers.ts";
import PluginSetupStepper from "./plugin-deploy/PluginSetupStepper.vue";

const { t } = useAdminI18n();
const emit = defineEmits<{
  deployed: [];
  "status-change": [status: PluginDeployStatusDTO];
}>();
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
    emit("status-change", next);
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
  if (st === "queued" || st === "in_progress") {
    startDeployPoll();
  }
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
    if (refresh || showToast) {
      toastApiError(err, t("common.error"));
    }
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

function getRepoMenuItems(spec: string): RinDropdownMenuItem[] {
  return [
    ...(!isBuiltinPluginSpec(spec)
      ? [
          {
            id: "open",
            label: t("adminPlugins.openRepo"),
            icon: ExternalLink,
            onSelect: () => {
              window.open(buildRepoGitHubUrl(spec), "_blank", "noopener,noreferrer");
            },
          },
        ]
      : []),
    {
      id: "remove",
      label: t("common.delete"),
      icon: Trash2,
      tone: "danger",
      disabled: savingRepos.value,
      onSelect: () => {
        void confirmRemoveRepo(spec);
      },
    },
  ];
}

async function handleDeployNow() {
  if (!status.value.app || !status.value.installation) return;
  const ok = await confirmDialog({
    title: t("adminPlugins.deployConfirmTitle"),
    description: t("adminPlugins.deployConfirmDesc", {
      count: status.value.plugins.length,
      branch: status.value.installation.defaultBranch,
      workflow: status.value.installation.workflowFile,
    }),
    confirmLabel: t("adminPlugins.deployNow"),
    cancelLabel: t("common.cancel"),
  });
  if (!ok) return;

  deploying.value = true;
  try {
    status.value = await pluginDeployApi.triggerPluginDeploy();
    toast.success(t("adminPlugins.deployTriggeredToast"));
    startPollingIfActive();
  } catch (err) {
    toastApiError(err, t("common.error"));
  } finally {
    deploying.value = false;
  }
}

async function refreshRunStatus(silent = false) {
  if (!silent) refreshingRun.value = true;
  const prevRun = status.value.lastDeploy;
  const prevKey = `${prevRun?.id ?? ""}:${prevRun?.status ?? ""}:${prevRun?.conclusion ?? ""}`;
  try {
    const res = await pluginDeployApi.getPluginDeployRunStatus();
    status.value = { ...status.value, lastDeploy: res.lastDeploy };
    const nextRun = res.lastDeploy;
    const nextKey = `${nextRun?.id ?? ""}:${nextRun?.status ?? ""}:${nextRun?.conclusion ?? ""}`;
    if (nextRun?.status !== "queued" && nextRun?.status !== "in_progress") {
      stopPolling();
    }
    if (
      nextRun?.status === "completed" &&
      nextRun.conclusion === "success" &&
      nextKey !== prevKey
    ) {
      coreApi.invalidatePluginCaches();
      emit("deployed");
    } else if (!silent) {
      toast.success(t("adminPlugins.runRefreshedToast"));
    }
  } catch {
    if (!silent) toast.error(t("common.error"));
  } finally {
    refreshingRun.value = false;
  }
}

const runStatusMeta = computed(() => {
  const run = status.value.lastDeploy;
  if (!run) return null;
  if (run.status === "completed") {
    return run.conclusion === "success"
      ? { label: t("adminPlugins.runSuccess"), tone: "success" as const }
      : { label: t("adminPlugins.runFailure"), tone: "danger" as const };
  }
  if (run.status === "in_progress") {
    return { label: t("adminPlugins.runInProgress"), tone: "accent" as const };
  }
  return { label: t("adminPlugins.runQueued"), tone: "warning" as const };
});
</script>

<template>
  <RinColumn :gap="4">
    <AdminSkeleton v-if="!hasLoaded" variant="inline" :label="t('common.loading')" />

    <!-- Onboarding Stepper: shown until GitHub App is both created AND installed -->
    <PluginSetupStepper
      v-else-if="!status.app || !status.installation"
      :status="status"
      :creating-app="creatingApp"
      :syncing-install="syncingInstall"
      @create-one-click="handleCreateApp()"
      @open-custom-create="customDialogOpen = true"
      @install="openInstallUrl"
      @sync-install="handleSyncInstallation"
      @disconnect="confirmDisconnect"
    />

    <!-- Connected View: App & Target + Live RIN_PLUGINS Variable + Deploy -->
    <RinColumn v-else :gap="5">
      <div class="deploy-target-strip">
        <RinRow :gap="4" align="center" justify="between" wrap>
          <RinColumn :gap="1" style="min-width: 0;">
            <RinRow :gap="2" align="center" wrap>
              <Github :size="16" class="deploy-muted-icon" />
              <h2 class="rin-text" data-size="sm" data-weight="semibold">
                {{ status.app.name }}
              </h2>
              <RinBadge tone="success">{{ t("adminPlugins.stepInstalled") }}</RinBadge>
            </RinRow>

            <RinRow :gap="2" align="center" wrap>
              <span class="rin-text" data-size="xs" data-tone="default">
                {{ status.installation.repoFullName }}
              </span>
              <span class="deploy-meta-pill">{{ status.installation.defaultBranch }}</span>
              <span class="rin-text" data-size="xs" data-tone="muted">
                {{ status.installation.workflowFile }}
              </span>
            </RinRow>
          </RinColumn>

          <RinRow :gap="2" align="center" wrap>
            <RinButton size="sm" variant="secondary" @click="openTargetDialog">
              <Settings2 :size="14" />
              <span>{{ t("adminPlugins.changeTarget") }}</span>
            </RinButton>
            <RinDropdownMenu :items="appMenuItems" :aria-label="t('common.moreActions')" />
          </RinRow>
        </RinRow>
      </div>

      <RinColumn :gap="3" class="deploy-section">
        <RinRow :gap="3" align="center" justify="between" wrap>
          <RinRow :gap="2" align="center" wrap>
            <Package :size="16" class="deploy-muted-icon" />
            <h2 class="rin-text" data-size="sm" data-weight="semibold">
              {{ t("adminPlugins.reposTitle") }}
            </h2>
            <RinBadge tone="muted">{{ t("adminPlugins.envSourceBadge") }}</RinBadge>
            <RinBadge v-if="status.hasPendingChanges" tone="accent">
              {{ t("adminPlugins.pendingBadge") }}
            </RinBadge>
          </RinRow>

          <RinRow :gap="2" align="center" wrap>
            <RinButton
              size="sm"
              variant="ghost"
              :disabled="refreshingRepos"
              @click="loadStatus(false, true, true)"
            >
              <RefreshCw :size="14" :class="{ 'plugin-spin': refreshingRepos }" />
              <span>
                {{
                  refreshingRepos
                    ? t("adminPlugins.refreshingRepos")
                    : t("adminPlugins.refreshRepos")
                }}
              </span>
            </RinButton>
            <RinButton size="sm" variant="secondary" @click="addRepoDialogOpen = true">
              <Plus :size="14" />
              <span>{{ t("adminPlugins.addRepo") }}</span>
            </RinButton>
            <RinButton
              size="sm"
              variant="primary"
              :disabled="deploying"
              @click="handleDeployNow"
            >
              <Rocket :size="14" />
              <span>{{ deploying ? t("adminPlugins.deploying") : t("adminPlugins.deployNow") }}</span>
            </RinButton>
          </RinRow>
        </RinRow>

        <RinCallout
          v-if="status.pluginsSyncError"
          tone="warning"
          :description="t('adminPlugins.syncErrorHint', { error: status.pluginsSyncError })"
        />

        <RinCallout
          v-else-if="status.hasPendingChanges"
          tone="info"
          :description="t('adminPlugins.pendingDeployNotice')"
        />

        <div v-if="status.plugins.length > 0" class="deploy-repo-list">
          <div v-for="spec in status.plugins" :key="spec" class="deploy-repo-row">
            <RinRow :gap="3" align="center" justify="between">
              <RinRow :gap="2" align="center" style="min-width: 0;">
                <Puzzle
                  v-if="isBuiltinPluginSpec(spec)"
                  :size="15"
                  class="deploy-row-icon deploy-row-icon--builtin"
                />
                <GitBranch v-else :size="15" class="deploy-row-icon" />
                <span class="rin-text" data-size="sm" data-weight="medium" data-truncate="true">
                  {{ splitRepoSpec(spec).repo }}
                </span>
                <RinBadge v-if="isBuiltinPluginSpec(spec)" tone="accent">
                  {{ t("adminPlugins.builtinOptInBadge") }}
                </RinBadge>
                <RinBadge v-else-if="splitRepoSpec(spec).ref" tone="muted">
                  {{ splitRepoSpec(spec).ref }}
                </RinBadge>
              </RinRow>
              <RinDropdownMenu :items="getRepoMenuItems(spec)" :aria-label="t('common.moreActions')" />
            </RinRow>
          </div>
        </div>

        <RinEmptyState v-else :title="t('adminPlugins.emptyRepos')">
          <template #action>
            <RinButton size="sm" variant="secondary" @click="addRepoDialogOpen = true">
              <Plus :size="14" />
              <span>{{ t("adminPlugins.addRepo") }}</span>
            </RinButton>
          </template>
        </RinEmptyState>
      </RinColumn>

      <div v-if="status.lastDeploy && runStatusMeta" class="deploy-run-bar">
        <RinRow :gap="3" align="center" justify="between" wrap>
          <RinRow :gap="2" align="center" wrap>
            <RinBadge :tone="runStatusMeta.tone">{{ runStatusMeta.label }}</RinBadge>
            <span class="rin-text" data-size="xs" data-tone="muted">
              {{ status.lastDeploy.workflowFile }} · {{ status.lastDeploy.ref }}
            </span>
          </RinRow>
          <RinRow :gap="2" align="center">
            <RinButton
              size="sm"
              variant="ghost"
              :disabled="refreshingRun"
              @click="refreshRunStatus(false)"
            >
              <RefreshCw :size="14" :class="{ 'plugin-spin': refreshingRun }" />
              <span>{{ t("adminPlugins.refreshRun") }}</span>
            </RinButton>
            <RinButton
              v-if="status.lastDeploy.htmlUrl"
              as="a"
              size="sm"
              variant="ghost"
              :href="status.lastDeploy.htmlUrl"
              target="_blank"
              rel="noopener noreferrer"
            >
              <ExternalLink :size="14" />
              <span>{{ t("adminPlugins.viewRun") }}</span>
            </RinButton>
          </RinRow>
        </RinRow>
      </div>
    </RinColumn>

    <GitHubAppCreateDialog
      v-model:open="customDialogOpen"
      :creating="creatingApp"
      @submit="handleCreateApp"
    />

    <DeployTargetDialog
      v-model:open="targetDialogOpen"
      :status="status"
      @update:status="status = $event"
    />

    <AddPluginRepoDialog
      v-model:open="addRepoDialogOpen"
      :existing-plugins="status.plugins"
      @saved="status = $event"
    />
  </RinColumn>
</template>

<style scoped lang="less">
.deploy-target-strip {
  padding: 0.75rem 1rem;
  border-radius: var(--rin-radius-md);
  border: 1px solid var(--rin-border);
  background: color-mix(in srgb, var(--rin-surface-muted) 22%, var(--rin-surface));
}

.deploy-muted-icon {
  color: var(--rin-text-muted);
  flex-shrink: 0;
}

.deploy-meta-pill {
  display: inline-flex;
  align-items: center;
  padding: 0.0625rem 0.4375rem;
  border-radius: 999px;
  border: 1px solid var(--rin-border);
  background: var(--rin-surface);
  font-size: 0.75rem;
  line-height: 1.4;
  color: var(--rin-text-muted);
}

.deploy-repo-list {
  border-radius: var(--rin-radius-md);
  border: 1px solid var(--rin-border);
  background: var(--rin-surface);
  overflow: hidden;
}

.deploy-repo-row {
  padding: 0.6875rem 0.875rem;
  background: var(--rin-surface);
  transition: background var(--rin-motion-fast);

  & + & {
    border-top: 1px solid var(--rin-border);
  }

  &:hover {
    background: color-mix(in srgb, var(--rin-surface-muted) 28%, transparent);
  }
}

.deploy-row-icon {
  color: var(--rin-text-muted);
  flex-shrink: 0;

  &--builtin {
    color: var(--rin-accent);
  }
}

.deploy-run-bar {
  padding: 0.625rem 0.875rem;
  border-radius: var(--rin-radius-md);
  border: 1px solid var(--rin-border);
  background: color-mix(in srgb, var(--rin-surface-muted) 14%, var(--rin-surface));
}

@keyframes plugin-spin {
  to {
    transform: rotate(360deg);
  }
}

.plugin-spin {
  animation: plugin-spin 0.8s linear infinite;
}
</style>
