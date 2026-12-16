<script setup lang="ts">
import type { PluginDeployStatusDTO } from "@openrin/contracts";
import {
  confirmDialog,
  RinBadge,
  RinButton,
  RinCard,
  RinColumn,
  RinDialog,
  RinDropdownMenu,
  type RinDropdownMenuItem,
  RinEmptyState,
  RinInput,
  RinRow,
  RinSelect,
  type RinSelectOption,
  RinTextarea,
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
import { computed, onMounted, onUnmounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { ApiClientError, apiClient } from "../lib/api-client.ts";
import { useAdminI18n } from "../lib/i18n.ts";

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
const customAppName = ref("");
const customOrg = ref("");

const targetDialogOpen = ref(false);
const savingTarget = ref(false);
const loadingTargetMeta = ref(false);
const targetRepo = ref("");
const targetBranch = ref("");
const targetWorkflow = ref("");

const addRepoDialogOpen = ref(false);
const newReposText = ref("");

let pollTimer: number | null = null;

function stopPolling() {
  if (pollTimer !== null) {
    window.clearInterval(pollTimer);
    pollTimer = null;
  }
}

function startPollingIfActive() {
  stopPolling();
  const st = status.value.lastDeploy?.status;
  if (st === "queued" || st === "in_progress") {
    pollTimer = window.setInterval(() => {
      void refreshRunStatus(true);
    }, 5000);
  }
}

async function loadStatus(refresh = false) {
  try {
    status.value = await apiClient.getPluginDeployStatus(refresh);
    startPollingIfActive();
  } catch (err) {
    if (refresh) {
      toast.error(err instanceof ApiClientError ? err.message : t("common.error"));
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

onUnmounted(() => {
  stopPolling();
});

function submitManifestForm(actionUrl: string, manifestJson: string) {
  const form = document.createElement("form");
  form.method = "POST";
  form.action = actionUrl;
  const input = document.createElement("input");
  input.type = "hidden";
  input.name = "manifest";
  input.value = manifestJson;
  form.appendChild(input);
  document.body.appendChild(form);
  form.submit();
}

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
    toast.error(err instanceof ApiClientError ? err.message : t("common.error"));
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
    toast.error(err instanceof ApiClientError ? err.message : t("common.error"));
  } finally {
    syncingInstall.value = false;
  }
}

async function openTargetDialog() {
  await loadStatus(true);
  targetRepo.value = status.value.installation?.repoFullName ?? "";
  targetBranch.value = status.value.installation?.defaultBranch ?? "main";
  targetWorkflow.value = status.value.installation?.workflowFile ?? "deploy-next.yml";
  targetDialogOpen.value = true;
}

const repoOptions = computed<RinSelectOption[]>(() =>
  (status.value.availableRepos ?? []).map((r) => ({
    value: r.fullName,
    label: `${r.fullName} (${r.defaultBranch})`,
  })),
);

const workflowOptions = computed<RinSelectOption[]>(() =>
  (status.value.availableWorkflows ?? []).map((w) => ({
    value: w.fileName,
    label: `${w.name} (${w.fileName})`,
  })),
);

const branchOptions = computed<RinSelectOption[]>(() => {
  const list = [...(status.value.availableBranches ?? [])];
  if (targetBranch.value && !list.includes(targetBranch.value)) {
    list.unshift(targetBranch.value);
  }
  return list.map((b) => ({ value: b, label: b }));
});

async function onTargetRepoChange(repoName: string) {
  targetRepo.value = repoName;
  const matched = status.value.availableRepos?.find((r) => r.fullName === repoName);
  if (matched) targetBranch.value = matched.defaultBranch;

  loadingTargetMeta.value = true;
  try {
    const nextStatus = await apiClient.getPluginDeployStatus(true, repoName);
    status.value = nextStatus;
    const workflows = nextStatus.availableWorkflows ?? [];
    const branches = nextStatus.availableBranches ?? [];
    const preferredWorkflow =
      workflows.find((w) => w.fileName === "deploy-next.yml")?.fileName ??
      workflows.find((w) => w.fileName === "deploy.yml")?.fileName ??
      workflows[0]?.fileName ??
      targetWorkflow.value;
    targetWorkflow.value = preferredWorkflow;
    if (preferredWorkflow.toLowerCase().includes("next") && branches.includes("next")) {
      targetBranch.value = "next";
    } else if (matched?.defaultBranch) {
      targetBranch.value = matched.defaultBranch;
    } else if (branches[0]) {
      targetBranch.value = branches[0];
    }
  } catch {
    // Keep local selection if refresh fails transiently
  } finally {
    loadingTargetMeta.value = false;
  }
}

async function saveTarget() {
  savingTarget.value = true;
  try {
    status.value = await apiClient.updatePluginDeployTarget({
      repoFullName: targetRepo.value,
      defaultBranch: targetBranch.value || undefined,
      workflowFile: targetWorkflow.value || undefined,
    });
    targetDialogOpen.value = false;
    toast.success(t("adminPlugins.targetSavedToast"));
  } catch (err) {
    toast.error(err instanceof ApiClientError ? err.message : t("common.error"));
  } finally {
    savingTarget.value = false;
  }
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
    toast.error(err instanceof ApiClientError ? err.message : t("common.error"));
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

function splitRepoSpec(spec: string): { repo: string; ref: string | null } {
  const idx = spec.indexOf("#");
  if (idx === -1) return { repo: spec, ref: null };
  return { repo: spec.slice(0, idx), ref: spec.slice(idx + 1) || null };
}

function fillExampleRepo() {
  const lines = newReposText.value
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (!lines.includes("openRin/theme-shiue#main")) {
    lines.push("openRin/theme-shiue#main");
    newReposText.value = lines.join("\n");
  }
}

async function saveAddedRepos() {
  const additions = newReposText.value
    .split(/[\r\n,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (additions.length === 0) return;
  savingRepos.value = true;
  try {
    status.value = await apiClient.savePluginRepos([...status.value.plugins, ...additions]);
    newReposText.value = "";
    addRepoDialogOpen.value = false;
    toast.success(t("adminPlugins.repoAddedToast"));
  } catch (err) {
    toast.error(err instanceof ApiClientError ? err.message : t("common.error"));
  } finally {
    savingRepos.value = false;
  }
}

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
    toast.error(err instanceof ApiClientError ? err.message : t("common.error"));
  } finally {
    savingRepos.value = false;
  }
}

function buildRepoGitHubUrl(spec: string): string {
  const { repo, ref } = splitRepoSpec(spec);
  const parts = repo.split("/").filter(Boolean);
  const owner = parts[0] ?? "";
  const name = parts[1] ?? "";
  const subpath = parts.slice(2).join("/");
  if (!owner || !name) return "https://github.com";
  const base = `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
  if (!ref && !subpath) return base;
  const branch = encodeURIComponent(ref || "HEAD");
  return subpath ? `${base}/tree/${branch}/${subpath}` : `${base}/tree/${branch}`;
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
    toast.error(err instanceof ApiClientError ? err.message : t("common.error"));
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
    <div v-if="!hasLoaded" class="admin-loading">{{ t("common.loading") }}</div>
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

        <div v-if="status.lastDeploy && runStatusMeta" class="admin-plugin-deploy-bar">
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
        </div>
        <span v-else-if="!status.installation" class="rin-text" data-size="xs" data-tone="muted">
          {{ t("adminPlugins.needInstallHint") }}
        </span>
      </RinColumn>
    </RinCard>
    </template>

    <!-- Custom App Creation Dialog -->
    <RinDialog v-model:open="customDialogOpen" :title="t('adminPlugins.customDialogTitle')">
      <RinColumn :gap="4">
        <RinInput
          v-model="customAppName"
          :label="t('adminPlugins.appNameLabel')"
          :placeholder="t('adminPlugins.appNamePlaceholder')"
        />
        <RinInput
          v-model="customOrg"
          :label="t('adminPlugins.orgLabel')"
          :placeholder="t('adminPlugins.orgPlaceholder')"
        />
        <RinRow :gap="2" justify="end">
          <RinButton variant="secondary" @click="customDialogOpen = false">
            {{ t("common.cancel") }}
          </RinButton>
          <RinButton
            variant="primary"
            :disabled="creatingApp"
            @click="handleCreateApp(customAppName, customOrg)"
          >
            {{ creatingApp ? t("adminPlugins.creating") : t("adminPlugins.createOneClick") }}
          </RinButton>
        </RinRow>
      </RinColumn>
    </RinDialog>

    <!-- Target Repo & Workflow Dialog -->
    <RinDialog v-model:open="targetDialogOpen" :title="t('adminPlugins.targetDialogTitle')">
      <RinColumn :gap="4">
        <div v-if="repoOptions.length > 0" class="rin-field">
          <label for="plugin-target-repo" class="rin-field-label">{{ t("adminPlugins.targetRepoLabel") }}</label>
          <RinSelect
            id="plugin-target-repo"
            :model-value="targetRepo"
            :options="repoOptions"
            @update:model-value="onTargetRepoChange"
          />
        </div>
        <RinInput v-else v-model="targetRepo" :label="t('adminPlugins.targetRepoLabel')" />

        <div v-if="(status?.availableBranches?.length ?? 0) > 0" class="rin-field">
          <label for="plugin-target-branch" class="rin-field-label">{{ t("adminPlugins.targetBranchLabel") }}</label>
          <RinSelect
            id="plugin-target-branch"
            :model-value="targetBranch"
            :options="branchOptions"
            :disabled="loadingTargetMeta"
            @update:model-value="targetBranch = $event"
          />
        </div>
        <RinInput v-else v-model="targetBranch" :label="t('adminPlugins.targetBranchLabel')" />

        <div v-if="workflowOptions.length > 0" class="rin-field">
          <label for="plugin-target-workflow" class="rin-field-label">{{ t("adminPlugins.targetWorkflowLabel") }}</label>
          <RinSelect
            id="plugin-target-workflow"
            :model-value="targetWorkflow"
            :options="workflowOptions"
            @update:model-value="targetWorkflow = $event"
          />
        </div>
        <RinInput v-else v-model="targetWorkflow" :label="t('adminPlugins.targetWorkflowLabel')" />

        <RinRow :gap="2" justify="end">
          <RinButton variant="secondary" @click="targetDialogOpen = false">
            {{ t("common.cancel") }}
          </RinButton>
          <RinButton variant="primary" :disabled="savingTarget || !targetRepo.trim()" @click="saveTarget">
            {{ t("common.save") }}
          </RinButton>
        </RinRow>
      </RinColumn>
    </RinDialog>

    <!-- Add Plugin Repositories Dialog -->
    <RinDialog v-model:open="addRepoDialogOpen" :title="t('adminPlugins.addRepoDialogTitle')">
      <RinColumn :gap="4">
        <RinTextarea
          v-model="newReposText"
          :rows="4"
          :label="t('adminPlugins.repoInputLabel')"
          :placeholder="t('adminPlugins.repoInputPlaceholder')"
        />
        <RinRow :gap="2" align="center" justify="between" wrap>
          <RinButton size="sm" variant="ghost" @click="fillExampleRepo">
            {{ t("adminPlugins.quickAddExample") }}
          </RinButton>
          <RinRow :gap="2">
            <RinButton variant="secondary" @click="addRepoDialogOpen = false">
              {{ t("common.cancel") }}
            </RinButton>
            <RinButton
              variant="primary"
              :disabled="savingRepos || !newReposText.trim()"
              @click="saveAddedRepos"
            >
              {{ t("common.save") }}
            </RinButton>
          </RinRow>
        </RinRow>
      </RinColumn>
    </RinDialog>
  </RinColumn>
</template>
