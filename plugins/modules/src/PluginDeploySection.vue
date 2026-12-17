<script setup lang="ts">
import { AdminSkeleton } from "@openrin/admin-sdk";
import type { PluginDeployStatusDTO } from "@openrin/contracts";
import {
  RinBadge,
  RinButton,
  RinCallout,
  RinColumn,
  RinDropdownMenu,
  RinEmptyState,
  RinRow,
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
} from "lucide-vue-next";
import AddPluginRepoDialog from "./plugin-deploy/AddPluginRepoDialog.vue";
import DeployTargetDialog from "./plugin-deploy/DeployTargetDialog.vue";
import GitHubAppCreateDialog from "./plugin-deploy/GitHubAppCreateDialog.vue";
import { isBuiltinPluginSpec, splitRepoSpec } from "./plugin-deploy/helpers.ts";
import PluginSetupStepper from "./plugin-deploy/PluginSetupStepper.vue";
import { usePluginDeploy } from "./use-plugin-deploy.ts";

const emit = defineEmits<{
  deployed: [];
  "status-change": [status: PluginDeployStatusDTO];
}>();

const {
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
} = usePluginDeploy({
  deployed: () => emit("deployed"),
  statusChange: (next) => emit("status-change", next),
});
</script>

<template>
  <RinColumn :gap="4">
    <AdminSkeleton v-if="!hasLoaded" variant="inline" :label="t('common.loading')" />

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

    <RinColumn v-else :gap="5">
      <div class="deploy-target-strip">
        <RinRow :gap="4" align="center" justify="between" wrap>
          <RinColumn :gap="1" style="min-width: 0;">
            <RinRow :gap="2" align="center" wrap>
              <Github :size="16" class="deploy-muted-icon" />
              <h2 class="rin-text" data-size="sm" data-weight="semibold">{{ status.app.name }}</h2>
              <RinBadge tone="success">{{ t("adminPlugins.stepInstalled") }}</RinBadge>
            </RinRow>

            <RinRow :gap="2" align="center" wrap>
              <span class="rin-text" data-size="xs" data-tone="default">{{
                status.installation.repoFullName
              }}</span>
              <span class="deploy-meta-pill">{{ status.installation.defaultBranch }}</span>
              <span class="rin-text" data-size="xs" data-tone="muted">{{
                status.installation.workflowFile
              }}</span>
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
              <span>{{
                refreshingRepos ? t("adminPlugins.refreshingRepos") : t("adminPlugins.refreshRepos")
              }}</span>
            </RinButton>
            <RinButton size="sm" variant="secondary" @click="addRepoDialogOpen = true">
              <Plus :size="14" />
              <span>{{ t("adminPlugins.addRepo") }}</span>
            </RinButton>
            <RinButton size="sm" variant="primary" :disabled="deploying" @click="handleDeployNow">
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
                <span class="rin-text" data-size="sm" data-weight="medium" data-truncate="true">{{
                  splitRepoSpec(spec).repo
                }}</span>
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

<style src="./plugin-deploy.less" scoped lang="less" />
