<script setup lang="ts">
import {
  AdminSkeleton,
  coreApi,
  setModuleStates,
  toastApiError,
  useAdminI18n,
} from "@openrin/admin-sdk";
import {
  type ModuleStateMap,
  type PluginDeployStatusDTO,
  type PluginOrphanDataDTO,
  type PluginRuntimeInfoDTO,
  resolveLocalizedMetadata,
} from "@openrin/contracts";
import type { TranslationKey } from "@openrin/i18n";
import {
  confirmDialog,
  RinBadge,
  RinButton,
  RinCard,
  RinColumn,
  RinEmptyState,
  RinInput,
  RinRow,
  toast,
} from "@openrin/ui";
import { Github, Package, Search, Trash2, X } from "lucide-vue-next";
import { computed, onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { pluginDeployApi } from "./deploy-api.ts";
import ModulePluginRow from "./ModulePluginRow.vue";
import PluginConfigDialog from "./PluginConfigDialog.vue";
import PluginPurgeDialog from "./PluginPurgeDialog.vue";
import PluginManageDialog from "./plugin-deploy/PluginManageDialog.vue";

const { t, locale } = useAdminI18n();
const route = useRoute();
const router = useRouter();

const plugins = ref<PluginRuntimeInfoDTO[]>([]);
const orphans = ref<PluginOrphanDataDTO[]>([]);
const modules = ref<ModuleStateMap | null>(null);
const loading = ref(true);
const saving = ref(false);

const activeTab = ref<"builtin" | "community">("builtin");
const searchQuery = ref("");

const configDialogOpen = ref(false);
const activeConfigPlugin = ref<PluginRuntimeInfoDTO | null>(null);

const purgeDialogOpen = ref(false);
const activePurgeId = ref<string | null>(null);
const activePurgeName = ref("");

const manageDialogOpen = ref(false);
const deployStatus = ref<PluginDeployStatusDTO | null>(
  pluginDeployApi.peekPluginDeployStatus() ?? null,
);

function getPluginLabel(plugin: PluginRuntimeInfoDTO): string {
  const resolved = resolveLocalizedMetadata(plugin, locale.value);
  if (resolved.name !== plugin.name) return resolved.name;
  if (plugin.community || plugin.kind === "theme") return plugin.name;
  const key = `adminModules.mod_${plugin.id.replaceAll("-", "_")}` as TranslationKey;
  const translated = t(key);
  return translated !== key ? translated : plugin.name;
}

function getPluginDescription(plugin: PluginRuntimeInfoDTO): string {
  return resolveLocalizedMetadata(plugin, locale.value).description;
}

function matchesQuery(plugin: PluginRuntimeInfoDTO, q: string): boolean {
  if (!q) return true;
  const needle = q.toLowerCase();
  const haystacks = [
    plugin.id,
    plugin.name,
    getPluginLabel(plugin),
    getPluginDescription(plugin),
    ...plugin.providedServices,
    ...plugin.requiredServices,
  ];
  return haystacks.some((item) => item.toLowerCase().includes(needle));
}

const builtinPlugins = computed(() => plugins.value.filter((p) => !p.community));
const communityPlugins = computed(() => plugins.value.filter((p) => p.community));
const installedThemes = computed(() => plugins.value.filter((p) => p.kind === "theme"));
const themesModuleEnabled = computed(() => modules.value?.themes !== false);

const trimmedSearch = computed(() => searchQuery.value.trim());
const currentTabPlugins = computed(() =>
  activeTab.value === "builtin" ? builtinPlugins.value : communityPlugins.value,
);
const otherTabPlugins = computed(() =>
  activeTab.value === "builtin" ? communityPlugins.value : builtinPlugins.value,
);
const filteredPlugins = computed(() =>
  currentTabPlugins.value.filter((p) => matchesQuery(p, trimmedSearch.value)),
);
const otherTabMatchCount = computed(() => {
  if (!trimmedSearch.value) return 0;
  return otherTabPlugins.value.filter((p) => matchesQuery(p, trimmedSearch.value)).length;
});

const manageBadgeMeta = computed(() => {
  if (deployStatus.value?.installation) {
    return { label: t("adminModules.appConnectedBadge"), tone: "success" as const };
  }
  if (deployStatus.value?.app) {
    return { label: t("adminModules.appNeedsInstallBadge"), tone: "accent" as const };
  }
  return { label: t("adminModules.appUnconfiguredBadge"), tone: "muted" as const };
});

async function refreshAll(force = false) {
  try {
    const [settingsRes, runtimeRes] = await Promise.all([
      coreApi.getAdminSettings(force),
      coreApi.getPluginRuntime(),
    ]);
    modules.value = { ...settingsRes.modules };
    setModuleStates(settingsRes.modules);
    plugins.value = runtimeRes.plugins;
    orphans.value = runtimeRes.orphans;
  } catch (err) {
    toast.error(err instanceof Error ? err.message : t("common.error"));
  } finally {
    loading.value = false;
  }
}

onMounted(async () => {
  const ghApp = route.query.gh_app;
  if (route.query.tab === "community" || ghApp === "created" || ghApp === "installed") {
    activeTab.value = "community";
  }
  if (route.query.manage === "1" || ghApp === "created" || ghApp === "installed") {
    manageDialogOpen.value = true;
    if (route.query.manage === "1") {
      void router.replace({ query: { ...route.query, manage: undefined } });
    }
  }
  void pluginDeployApi
    .getPluginDeployStatus(false)
    .then((s) => {
      deployStatus.value = s;
    })
    .catch(() => {});
  await refreshAll(false);
});

async function toggleModule(id: string) {
  if (!modules.value) return;
  saving.value = true;
  const nextEnabled = !modules.value[id];
  const next = { ...modules.value, [id]: nextEnabled };
  try {
    await coreApi.updateModules({ modules: { [id]: nextEnabled } });
    modules.value = next;
    setModuleStates(next);
    await refreshAll(true);
    toast.success(t("adminModules.saved"));
  } catch (err) {
    toastApiError(err, t("common.error"));
  } finally {
    saving.value = false;
  }
}

async function confirmDisableModule(plugin: PluginRuntimeInfoDTO) {
  const ok = await confirmDialog({
    title: t("adminConfirm.disableModuleTitle"),
    description: t("adminConfirm.disableModuleDesc", { name: getPluginLabel(plugin) }),
    confirmLabel: t("common.disable"),
    cancelLabel: t("common.cancel"),
    tone: "danger",
  });
  if (ok) {
    await toggleModule(plugin.id);
  }
}

function openConfig(plugin: PluginRuntimeInfoDTO) {
  activeConfigPlugin.value = plugin;
  configDialogOpen.value = true;
}

function openPurge(id: string, name: string) {
  activePurgeId.value = id;
  activePurgeName.value = name;
  purgeDialogOpen.value = true;
}

function findFallbackTheme(plugin: PluginRuntimeInfoDTO): PluginRuntimeInfoDTO | null {
  return (
    installedThemes.value.find((t) => t.id === "classic" && t.id !== plugin.id) ??
    installedThemes.value.find((t) => t.id !== plugin.id) ??
    null
  );
}

async function activateTheme(plugin: PluginRuntimeInfoDTO) {
  saving.value = true;
  try {
    await coreApi.updateTheme({ activeThemeId: plugin.id });
    await refreshAll(true);
    toast.success(t("adminModules.themeActivated", { name: getPluginLabel(plugin) }));
  } catch (err) {
    toastApiError(err, t("common.error"));
  } finally {
    saving.value = false;
  }
}

async function confirmDisableTheme(plugin: PluginRuntimeInfoDTO) {
  const fallback = findFallbackTheme(plugin);
  if (!fallback) return;
  const ok = await confirmDialog({
    title: t("adminConfirm.disableThemeTitle"),
    description: t("adminConfirm.disableThemeDesc", {
      name: getPluginLabel(plugin),
      fallback: getPluginLabel(fallback),
    }),
    confirmLabel: t("common.disable"),
    cancelLabel: t("common.cancel"),
    tone: "danger",
  });
  if (!ok) return;
  saving.value = true;
  try {
    await coreApi.updateTheme({ activeThemeId: fallback.id });
    await refreshAll(true);
    toast.success(
      t("adminModules.themeDisabled", {
        name: getPluginLabel(plugin),
        fallback: getPluginLabel(fallback),
      }),
    );
  } catch (err) {
    toastApiError(err, t("common.error"));
  } finally {
    saving.value = false;
  }
}

function switchToOtherTab() {
  activeTab.value = activeTab.value === "builtin" ? "community" : "builtin";
}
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

<style scoped lang="less">
.modules-tabs {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  height: 2.25rem;
  box-sizing: border-box;
  padding: 0.1875rem;
  border-radius: var(--rin-radius-md);
  border: 1px solid var(--rin-border);
  background: color-mix(in srgb, var(--rin-surface-muted) 35%, var(--rin-surface));
}

.modules-tab {
  display: inline-flex;
  align-items: center;
  gap: 0.5rem;
  height: 100%;
  padding: 0 0.625rem;
  border: 0;
  border-radius: var(--rin-radius-sm);
  background: transparent;
  color: var(--rin-text-muted);
  font-size: 0.8125rem;
  font-weight: 500;
  cursor: pointer;
  transition: background var(--rin-motion-fast), color var(--rin-motion-fast);

  &[data-active="true"] {
    background: var(--rin-surface);
    color: var(--rin-text);
    box-shadow: var(--rin-shadow-sm);
  }
}

.modules-toolbar-right {
  flex: 1 1 280px;
  justify-content: flex-end;
}

.modules-manage-btn {
  padding-inline: 0.75rem;
  font-size: 0.8125rem;
}

.modules-search-wrap {
  position: relative;
  width: min(260px, 100%);
  display: flex;
  align-items: center;
}

.modules-search-icon {
  position: absolute;
  left: 0.625rem;
  color: var(--rin-text-muted);
  pointer-events: none;
  z-index: 1;
}

.modules-search-input {
  width: 100%;

  :deep(input) {
    padding-left: 2rem;
    padding-right: 1.75rem;
  }
}

.modules-search-clear {
  position: absolute;
  right: 0.5rem;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  background: transparent;
  color: var(--rin-text-muted);
  cursor: pointer;
  padding: 0;

  &:hover {
    color: var(--rin-text);
  }
}

.plugin-list {
  display: flex;
  flex-direction: column;
}

.orphan-list {
  display: flex;
  flex-direction: column;
  gap: var(--rin-space-2);
}

.orphan-row {
  padding: var(--rin-space-2) var(--rin-space-3);
  border: 1px solid var(--rin-border);
  border-radius: var(--rin-radius-md);
}
</style>
