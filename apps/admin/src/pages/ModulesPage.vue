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
  RinDropdownMenu,
  type RinDropdownMenuItem,
  RinRow,
  toast,
} from "@openrin/ui";
import { Palette, PowerOff, Settings2, Trash2 } from "lucide-vue-next";
import { onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import PluginConfigDialog from "../components/PluginConfigDialog.vue";
import PluginDeploySection from "../components/PluginDeploySection.vue";
import PluginPurgeDialog from "../components/PluginPurgeDialog.vue";

const { t, locale } = useAdminI18n();
const router = useRouter();
const plugins = ref<PluginRuntimeInfoDTO[]>([]);
const orphans = ref<PluginOrphanDataDTO[]>([]);
const modules = ref<ModuleStateMap | null>(null);
const loading = ref(true);
const saving = ref(false);

const configDialogOpen = ref(false);
const activeConfigPlugin = ref<PluginRuntimeInfoDTO | null>(null);

const purgeDialogOpen = ref(false);
const activePurgeId = ref<string | null>(null);
const activePurgeName = ref("");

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

function getStateTone(state: PluginRuntimeInfoDTO["state"]) {
  if (state === "active") return "success";
  if (state === "pending") return "warning";
  if (state === "failed") return "danger";
  return "muted";
}

function getStateLabel(state: PluginRuntimeInfoDTO["state"]): string {
  if (state === "active") return t("adminModules.stateActive");
  if (state === "pending") return t("adminModules.statePending");
  if (state === "failed") return t("adminModules.stateFailed");
  return t("adminModules.stateDisabled");
}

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

function getModuleMenuItems(plugin: PluginRuntimeInfoDTO): RinDropdownMenuItem[] {
  const items: RinDropdownMenuItem[] = [];
  if (plugin.configSchema.length > 0) {
    items.push({
      id: "configure",
      label: t("adminModules.configure"),
      icon: Settings2,
      disabled: saving.value,
      onSelect: () => openConfig(plugin),
    });
  }
  items.push({
    id: "disable",
    label: t("common.disable"),
    icon: PowerOff,
    tone: "danger",
    disabled: saving.value,
    onSelect: () => {
      void confirmDisableModule(plugin);
    },
  });
  return items;
}
</script>

<template>
  <RinColumn :gap="5">
    <AdminSkeleton v-if="loading" variant="list" />

    <RinCard v-else variant="elevated" padding="none">
      <div class="plugin-list">
        <div v-for="plugin in plugins" :key="plugin.id" class="plugin-row">
          <div class="plugin-main">
            <RinRow :gap="2" align="center" wrap>
              <h3 class="rin-text" data-size="sm" data-weight="semibold">
                {{ getPluginLabel(plugin) }}
              </h3>
              <span v-if="plugin.version" class="plugin-version">v{{ plugin.version }}</span>
              <RinBadge :tone="getStateTone(plugin.state)">
                {{ getStateLabel(plugin.state) }}
              </RinBadge>
              <RinBadge v-if="plugin.kind === 'theme'" tone="accent">
                {{ t("adminModules.themeBadge") }}
              </RinBadge>
              <RinBadge v-if="plugin.locked && !plugin.community" tone="default">
                {{ t("adminModules.builtinBadge") }}
              </RinBadge>
              <RinBadge v-else-if="plugin.community" tone="accent">
                {{ t("adminModules.communityBadge") }}
              </RinBadge>
            </RinRow>

            <p
              v-if="getPluginDescription(plugin)"
              class="plugin-desc"
              :title="getPluginDescription(plugin)"
            >
              {{ getPluginDescription(plugin) }}
            </p>

            <RinRow
              v-if="
                plugin.providedServices.length > 0 ||
                plugin.requiredServices.length > 0 ||
                plugin.optionalServices.length > 0 ||
                plugin.ownedTables.length > 0
              "
              :gap="2"
              wrap
              class="plugin-meta-row"
            >
              <RinBadge v-for="svc in plugin.providedServices" :key="`p:${svc}`" tone="accent">
                {{ t("adminModules.providesLabel") }}: {{ svc }}
              </RinBadge>
              <RinBadge v-for="svc in plugin.requiredServices" :key="`r:${svc}`" tone="default">
                {{ t("adminModules.requiresLabel") }}: {{ svc }}
              </RinBadge>
              <RinBadge v-for="svc in plugin.optionalServices" :key="`o:${svc}`" tone="muted">
                {{ t("adminModules.optionalLabel") }}: {{ svc }}
              </RinBadge>
              <RinBadge v-if="plugin.ownedTables.length > 0" tone="muted">
                {{ t("adminModules.tablesLabel") }}: {{ plugin.ownedTables.length }}
              </RinBadge>
            </RinRow>

            <p v-if="plugin.error" class="plugin-error-text">
              {{ plugin.error }}
            </p>
          </div>

          <RinRow :gap="2" align="center" class="plugin-actions">
            <template v-if="plugin.kind === 'theme'">
              <RinButton
                v-if="!plugin.enabled"
                variant="primary"
                size="sm"
                :disabled="saving"
                @click="activateTheme(plugin)"
              >
                {{ t("common.enable") }}
              </RinButton>
              <RinButton
                variant="secondary"
                size="sm"
                :disabled="saving"
                @click="router.push('/themes')"
              >
                <Palette :size="14" />
                <span>{{ t("adminModules.manageTheme") }}</span>
              </RinButton>
            </template>
            <template v-else>
              <RinButton
                v-if="!plugin.enabled && plugin.configSchema.length > 0"
                variant="secondary"
                size="sm"
                :disabled="saving"
                @click="openConfig(plugin)"
              >
                <Settings2 :size="14" />
                <span>{{ t("adminModules.configure") }}</span>
              </RinButton>
              <RinButton
                v-if="!plugin.enabled"
                variant="primary"
                size="sm"
                :disabled="saving"
                @click="toggleModule(plugin.id)"
              >
                {{ t("common.enable") }}
              </RinButton>
              <RinButton
                v-if="!plugin.enabled && !plugin.locked"
                variant="ghost"
                size="sm"
                :disabled="saving"
                :title="t('adminModules.purgeAction')"
                :aria-label="t('adminModules.purgeAction')"
                @click="openPurge(plugin.id, getPluginLabel(plugin))"
              >
                <Trash2 :size="14" />
              </RinButton>
              <RinDropdownMenu
                v-if="plugin.enabled && !plugin.locked"
                :items="getModuleMenuItems(plugin)"
                :aria-label="t('common.moreActions')"
              />
              <RinButton
                v-else-if="plugin.enabled && plugin.locked && plugin.configSchema.length > 0"
                variant="secondary"
                size="sm"
                :disabled="saving"
                @click="openConfig(plugin)"
              >
                <Settings2 :size="14" />
                <span>{{ t("adminModules.configure") }}</span>
              </RinButton>
            </template>
          </RinRow>
        </div>
      </div>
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

    <PluginDeploySection @deployed="refreshAll(true)" />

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
.plugin-list {
  display: flex;
  flex-direction: column;
}

.plugin-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--rin-space-4);
  padding: var(--rin-space-4) var(--rin-space-5);
  border-bottom: 1px solid var(--rin-border);

  &:last-child {
    border-bottom: none;
  }

  @media (max-width: 640px) {
    flex-direction: column;
    align-items: stretch;
  }
}

.plugin-main {
  display: flex;
  flex-direction: column;
  gap: var(--rin-space-1);
  min-width: 0;
  flex: 1;
}

.plugin-version {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 0.75rem;
  color: var(--rin-text-muted);
}

.plugin-desc {
  margin: 0;
  font-size: 0.8125rem;
  line-height: 1.45;
  color: var(--rin-text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.plugin-meta-row {
  margin-top: var(--rin-space-1);
}

.plugin-actions {
  flex-shrink: 0;
}

.plugin-error-text {
  margin: 0;
  font-size: 0.75rem;
  color: var(--rin-danger);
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
