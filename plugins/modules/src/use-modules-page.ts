import { coreApi, setModuleStates, toastApiError, useAdminI18n } from "@openrin/admin-runtime";
import {
  type ModuleStateMap,
  type PluginDeployStatusDTO,
  type PluginOrphanDataDTO,
  type PluginRuntimeInfoDTO,
  resolveLocalizedMetadata,
} from "@openrin/contracts";
import type { TranslationKey } from "@openrin/i18n";
import { confirmDialog, toast } from "@openrin/ui";
import { computed, onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { pluginDeployApi } from "./deploy-api.ts";

export function useModulesPage() {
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
    return [
      plugin.id,
      plugin.name,
      getPluginLabel(plugin),
      getPluginDescription(plugin),
      ...plugin.providedServices,
      ...plugin.requiredServices,
    ].some((item) => item.toLowerCase().includes(needle));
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
    if (ok) await toggleModule(plugin.id);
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

  return {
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
  };
}
