<script setup lang="ts">
import { AdminSkeleton } from "@openrin/admin-sdk";
import {
  RinBadge,
  RinButton,
  RinCard,
  RinColumn,
  RinEmptyState,
  RinInput,
  RinRow,
} from "@openrin/ui";
import { Github, Package, Search, Trash2, X } from "lucide-vue-next";
import ModulePluginRow from "./ModulePluginRow.vue";
import PluginConfigDialog from "./PluginConfigDialog.vue";
import PluginPurgeDialog from "./PluginPurgeDialog.vue";
import PluginManageDialog from "./plugin-deploy/PluginManageDialog.vue";
import { useModulesPage } from "./use-modules-page.ts";

const {
  t,
  router,
  orphans,
  loading,
  saving,
  activeTab,
  searchQuery,
  configDialogOpen,
  activeConfigPlugin,
  purgeDialogOpen,
  activePurgeId,
  activePurgeName,
  manageDialogOpen,
  deployStatus,
  builtinPlugins,
  communityPlugins,
  themesModuleEnabled,
  trimmedSearch,
  filteredPlugins,
  otherTabMatchCount,
  manageBadgeMeta,
  getPluginLabel,
  getPluginDescription,
  refreshAll,
  toggleModule,
  confirmDisableModule,
  openConfig,
  openPurge,
  findFallbackTheme,
  activateTheme,
  confirmDisableTheme,
  switchToOtherTab,
} = useModulesPage();
</script>

<template>
  <RinColumn :gap="4">
    <AdminSkeleton v-if="loading" variant="list" />

    <template v-else>
      <RinRow :gap="3" align="center" justify="between" wrap>
        <div class="modules-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            class="modules-tab"
            :aria-selected="activeTab === 'builtin'"
            :data-active="activeTab === 'builtin'"
            @click="activeTab = 'builtin'"
          >
            <span>{{ t("adminModules.tabBuiltin") }}</span>
            <RinBadge :tone="activeTab === 'builtin' ? 'accent' : 'muted'">
              {{ builtinPlugins.length }}
            </RinBadge>
          </button>
          <button
            type="button"
            role="tab"
            class="modules-tab"
            :aria-selected="activeTab === 'community'"
            :data-active="activeTab === 'community'"
            @click="activeTab = 'community'"
          >
            <span>{{ t("adminModules.tabCommunity") }}</span>
            <RinBadge :tone="activeTab === 'community' ? 'accent' : 'muted'">
              {{ communityPlugins.length }}
            </RinBadge>
          </button>
        </div>

        <RinRow :gap="2" align="center" wrap class="modules-toolbar-right">
          <div class="modules-search-wrap">
            <Search :size="14" class="modules-search-icon" />
            <RinInput
              v-model="searchQuery"
              class="modules-search-input"
              :placeholder="t('adminModules.searchPlaceholder')"
            />
            <button
              v-if="searchQuery"
              type="button"
              class="modules-search-clear"
              :aria-label="t('adminModules.clearSearch')"
              @click="searchQuery = ''"
            >
              <X :size="13" />
            </button>
          </div>

          <RinButton
            variant="secondary"
            size="md"
            class="modules-manage-btn"
            @click="manageDialogOpen = true"
          >
            <Github :size="14" />
            <span>{{ t("adminModules.managePluginsBtn") }}</span>
            <RinBadge :tone="manageBadgeMeta.tone">{{ manageBadgeMeta.label }}</RinBadge>
          </RinButton>
        </RinRow>
      </RinRow>

      <RinCard v-if="filteredPlugins.length > 0" variant="elevated" padding="none">
        <div class="plugin-list">
          <ModulePluginRow
            v-for="plugin in filteredPlugins"
            :key="plugin.id"
            :plugin="plugin"
            :label="getPluginLabel(plugin)"
            :description="getPluginDescription(plugin)"
            :saving="saving"
            :can-disable-theme="
              plugin.kind === 'theme' && plugin.enabled && Boolean(findFallbackTheme(plugin))
            "
            :show-manage-theme="themesModuleEnabled"
            @toggle="toggleModule"
            @disable="confirmDisableModule"
            @disable-theme="confirmDisableTheme"
            @configure="openConfig"
            @purge="openPurge"
            @activate-theme="activateTheme"
            @manage-theme="router.push('/themes')"
          />
        </div>
      </RinCard>

      <RinCard v-else variant="elevated" padding="md">
        <RinEmptyState
          v-if="trimmedSearch"
          :icon="Search"
          :title="t('adminModules.searchEmptyTitle')"
          :description="t('adminModules.searchEmptyDesc', { query: trimmedSearch })"
        >
          <template #action>
            <RinRow :gap="2" align="center" wrap justify="center">
              <RinButton size="sm" variant="secondary" @click="searchQuery = ''">
                {{ t("adminModules.clearSearch") }}
              </RinButton>
              <RinButton
                v-if="otherTabMatchCount > 0"
                size="sm"
                variant="primary"
                @click="switchToOtherTab"
              >
                {{
                  t("adminModules.searchFoundInOtherTab", {
                    count: otherTabMatchCount,
                    tab:
                      activeTab === "builtin"
                        ? t("adminModules.tabCommunity")
                        : t("adminModules.tabBuiltin"),
                  })
                }}
              </RinButton>
            </RinRow>
          </template>
        </RinEmptyState>

        <RinEmptyState
          v-else
          :icon="Package"
          :title="t('adminModules.emptyCommunityTitle')"
          :description="t('adminModules.emptyCommunityDesc')"
        >
          <template #action>
            <RinButton size="sm" variant="primary" @click="manageDialogOpen = true">
              <Github :size="14" />
              <span>{{ t("adminModules.managePluginsBtn") }}</span>
            </RinButton>
          </template>
        </RinEmptyState>
      </RinCard>

      <RinCard v-if="orphans.length > 0" variant="elevated" padding="md">
        <RinColumn :gap="3">
          <RinColumn :gap="1">
            <h3 class="rin-text" data-size="sm" data-weight="semibold">
              {{ t("adminModules.orphanedTitle") }}
            </h3>
            <p class="rin-text" data-size="xs" data-tone="muted" style="margin: 0;">
              {{ t("adminModules.orphanedDesc") }}
            </p>
          </RinColumn>
          <div class="orphan-list">
            <RinRow
              v-for="orphan in orphans"
              :key="orphan.pluginId"
              align="center"
              justify="between"
              :gap="3"
              class="orphan-row"
            >
              <RinColumn :gap="1">
                <code class="rin-text" data-size="sm" data-weight="medium">{{ orphan.pluginId }}</code>
                <span class="rin-text" data-size="xs" data-tone="muted">
                  {{
                    t("adminModules.orphanedMeta", {
                      tables: orphan.tables.length,
                      kv: orphan.kvCount,
                      migrations: orphan.migrationCount,
                    })
                  }}
                </span>
              </RinColumn>
              <RinButton
                variant="danger"
                size="sm"
                @click="openPurge(orphan.pluginId, orphan.pluginId)"
              >
                <Trash2 :size="14" />
                <span>{{ t("adminModules.purgeAction") }}</span>
              </RinButton>
            </RinRow>
          </div>
        </RinColumn>
      </RinCard>
    </template>

    <PluginManageDialog
      v-model:open="manageDialogOpen"
      @deployed="refreshAll(true)"
      @status-change="deployStatus = $event"
    />

    <PluginConfigDialog
      v-model:open="configDialogOpen"
      :plugin="activeConfigPlugin"
      @saved="refreshAll(true)"
    />

    <PluginPurgeDialog
      v-model:open="purgeDialogOpen"
      :plugin-id="activePurgeId"
      :plugin-name="activePurgeName"
      @purged="refreshAll(true)"
    />
  </RinColumn>
</template>

<style src="./modules-page.less" scoped lang="less" />
