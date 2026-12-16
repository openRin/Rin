<script setup lang="ts">
import type { PluginDeployStatusDTO } from "@openrin/contracts";
import {
  confirmDialog,
  RinBadge,
  RinButton,
  RinCallout,
  RinCard,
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
  RefreshCw,
  Rocket,
  Settings2,
  Trash2,
  Unplug,
} from "lucide-vue-next";
import { computed, onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { usePolling } from "../composables/usePolling.ts";
import { apiClient } from "../lib/api-client.ts";
import { useAdminI18n } from "../lib/i18n.ts";
import { toastApiError } from "../lib/ui-utils.ts";
import AdminSkeleton from "./AdminSkeleton.vue";
import AddPluginRepoDialog from "./plugin-deploy/AddPluginRepoDialog.vue";
import DeployTargetDialog from "./plugin-deploy/DeployTargetDialog.vue";
import GitHubAppCreateDialog from "./plugin-deploy/GitHubAppCreateDialog.vue";
import { buildRepoGitHubUrl, splitRepoSpec, submitManifestForm } from "./plugin-deploy/helpers.ts";

const { t } = useAdminI18n();
const emit = defineEmits<{ deployed: [] }>();
const route = useRoute();
const router = useRouter();

const cachedStatus = apiClient.peekPluginDeployStatus();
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

const creatingApp = ref(false);
const syncingInstall = ref(false);
const savingRepos = ref(false);
const deploying = ref(false);
const refreshingRun = ref(false);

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

async function loadStatus(refresh = false) {
  try {
    status.value = await apiClient.getPluginDeployStatus(refresh);
    startPollingIfActive();
  } catch (err) {
    if (refresh) {
      toastApiError(err, t("common.error"));
    }
  } finally {
    hasLoaded.value = true;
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
  await loadStatus(ghAppQuery === "installed");
});

async function handleCreateApp(appName?: string, org?: string) {
  creatingApp.value = true;
  try {
    const res = await apiClient.createGitHubAppManifest({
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
    status.value = await apiClient.syncGitHubAppInstallations();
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
    status.value = await apiClient.disconnectGitHubApp();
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
    status.value = await apiClient.savePluginRepos(
      status.value.plugins.filter((item) => item !== spec),
    );
    toast.success(t("adminPlugins.repoRemovedToast"));
  } catch (err) {
    toastApiError(err, t("common.error"));
  } finally {
    savingRepos.value = false;
  }
}

function getRepoMenuItems(spec: string): RinDropdownMenuItem[] {
  return [
    {
      id: "open",
      label: t("adminPlugins.openRepo"),
      icon: ExternalLink,
      onSelect: () => {
        window.open(buildRepoGitHubUrl(spec), "_blank", "noopener,noreferrer");
      },
    },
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
    status.value = await apiClient.triggerPluginDeploy();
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
    const res = await apiClient.getPluginDeployRunStatus();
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
      apiClient.invalidatePluginCaches();
      emit("deployed");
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
  return { label: t("adminPlugins.runQueued"), tone: "muted" as const };
});
</script>

<template>
  <RinColumn :gap="4">
    <AdminSkeleton v-if="!hasLoaded" variant="inline" :label="t('common.loading')" />
    <template v-else>
      <!-- GitHub App Setup & Target Card -->
    <RinCard variant="elevated" padding="md">
      <RinRow :gap="4" align="center" justify="between" wrap>
        <RinColumn :gap="1" style="min-width: 0;">
          <RinRow :gap="2" align="center" wrap>
            <Github :size="16" />
            <h2 class="rin-text" data-size="sm" data-weight="semibold">
              {{ t("adminPlugins.appTitle") }}
            </h2>
            <RinBadge :tone="status.installation ? 'success' : status.app ? 'accent' : 'muted'">
              {{
                status.installation
                  ? t("adminPlugins.stepInstalled")
                  : status.app
                    ? t("adminPlugins.stepCreated")
                    : t("adminPlugins.stepPending")
              }}
            </RinBadge>
          </RinRow>

          <RinRow v-if="status.app" :gap="2" align="center" wrap>
            <span class="rin-text" data-size="xs" data-tone="muted">
              {{ status.app.name }}
            </span>
            <template v-if="status.installation">
              <span class="rin-text" data-size="xs" data-tone="muted">·</span>
              <span class="rin-text" data-size="xs" data-tone="default">
                {{ status.installation.repoFullName }}
              </span>
              <RinBadge tone="muted">{{ status.installation.defaultBranch }}</RinBadge>
              <span class="rin-text" data-size="xs" data-tone="muted">
                {{ status.installation.workflowFile }}
              </span>
            </template>
          </RinRow>
        </RinColumn>

        <RinRow :gap="2" align="center" wrap>
          <template v-if="!status.app">
            <RinButton
              size="sm"
              variant="secondary"
              :disabled="creatingApp"
              @click="customDialogOpen = true"
            >
              {{ t("adminPlugins.customOptions") }}
            </RinButton>
            <RinButton
              size="sm"
              variant="primary"
              :disabled="creatingApp"
              @click="handleCreateApp()"
            >
              <Github :size="14" />
              {{ creatingApp ? t("adminPlugins.creating") : t("adminPlugins.createOneClick") }}
            </RinButton>
          </template>

          <template v-else-if="!status.installation">
            <RinButton
              size="sm"
              variant="secondary"
              :disabled="syncingInstall"
              @click="handleSyncInstallation"
            >
              <RefreshCw :size="14" />
              {{ syncingInstall ? t("adminPlugins.syncing") : t("adminPlugins.syncInstall") }}
            </RinButton>
            <RinButton size="sm" variant="primary" @click="openInstallUrl">
              <ExternalLink :size="14" />
              {{ t("adminPlugins.installOneClick") }}
            </RinButton>
            <RinDropdownMenu :items="appMenuItems" :aria-label="t('common.moreActions')" />
          </template>

          <template v-else>
            <RinButton size="sm" variant="secondary" @click="openTargetDialog">
              <Settings2 :size="14" />
              {{ t("adminPlugins.changeTarget") }}
            </RinButton>
            <RinDropdownMenu :items="appMenuItems" :aria-label="t('common.moreActions')" />
          </template>
        </RinRow>
      </RinRow>
    </RinCard>

    <!-- Plugin Repositories & Manual Deploy Card -->
    <RinCard variant="elevated" padding="md">
      <RinColumn :gap="4">
        <RinRow :gap="3" align="center" justify="between" wrap>
          <RinRow :gap="2" align="center" wrap>
            <Package :size="16" />
            <h2 class="rin-text" data-size="sm" data-weight="semibold">
              {{ t("adminPlugins.reposTitle") }}
            </h2>
            <RinBadge v-if="status.hasPendingChanges" tone="accent">
              {{ t("adminPlugins.pendingBadge") }}
            </RinBadge>
          </RinRow>

          <RinRow :gap="2" align="center" wrap>
            <RinButton size="sm" variant="secondary" @click="addRepoDialogOpen = true">
              <Plus :size="14" />
              {{ t("adminPlugins.addRepo") }}
            </RinButton>
            <RinButton
              size="sm"
              variant="primary"
              :disabled="!status.installation || deploying"
              @click="handleDeployNow"
            >
              <Rocket :size="14" />
              {{ deploying ? t("adminPlugins.deploying") : t("adminPlugins.deployNow") }}
            </RinButton>
          </RinRow>
        </RinRow>

        <RinColumn v-if="status.plugins.length > 0" :gap="2">
          <div
            v-for="spec in status.plugins"
            :key="spec"
            class="admin-plugin-repo-item"
          >
            <RinRow :gap="3" align="center" justify="between">
              <RinRow :gap="2" align="center" style="min-width: 0;">
                <GitBranch :size="14" />
                <span class="rin-text" data-size="sm" data-weight="medium" data-truncate="true">
                  {{ splitRepoSpec(spec).repo }}
                </span>
                <RinBadge v-if="splitRepoSpec(spec).ref" tone="muted">
                  {{ splitRepoSpec(spec).ref }}
                </RinBadge>
              </RinRow>
              <RinDropdownMenu :items="getRepoMenuItems(spec)" :aria-label="t('common.moreActions')" />
            </RinRow>
          </div>
        </RinColumn>

        <RinEmptyState v-else :title="t('adminPlugins.emptyRepos')">
          <template #action>
            <RinButton size="sm" variant="secondary" @click="addRepoDialogOpen = true">
              <Plus :size="14" />
              {{ t("adminPlugins.addRepo") }}
            </RinButton>
          </template>
        </RinEmptyState>

        <RinCallout v-if="status.lastDeploy && runStatusMeta" tone="neutral" compact>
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
                <RefreshCw :size="14" />
                {{ t("adminPlugins.refreshRun") }}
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
                {{ t("adminPlugins.viewRun") }}
              </RinButton>
            </RinRow>
          </RinRow>
        </RinCallout>
        <span v-else-if="!status.installation" class="rin-text" data-size="xs" data-tone="muted">
          {{ t("adminPlugins.needInstallHint") }}
        </span>
      </RinColumn>
    </RinCard>
    </template>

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
