import {
  adminNavItems,
  coreApi,
  hasLoadedModuleStates,
  isModuleEnabled,
  moduleStates,
  refreshSystemNotices,
  sessionState,
  useAdminI18n,
} from "@openrin/admin-runtime";
import type { FeatureId } from "@openrin/contracts";
import type { ResourceUiManifest } from "@openrin/edge-core/resources";
import type { TranslationKey } from "@openrin/i18n";
import {
  Activity,
  AlertTriangle,
  Bell,
  CheckCircle2,
  FileText,
  Gauge,
  Globe,
  HeartHandshake,
  Image,
  type LayoutDashboard,
  MessageSquare,
  Puzzle,
  Radio,
  Server,
  Settings,
  Shield,
  Sparkles,
  Upload,
  Users,
  Webhook,
} from "lucide-vue-next";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { routeNavigationState } from "../router/index.ts";

const PLUGIN_ICON_MAP: Record<string, typeof LayoutDashboard> = {
  activity: Activity,
  "alert-triangle": AlertTriangle,
  bell: Bell,
  "check-circle": CheckCircle2,
  gauge: Gauge,
  radio: Radio,
  server: Server,
  shield: Shield,
  webhook: Webhook,
  sparkles: Sparkles,
  "message-square": MessageSquare,
  "heart-handshake": HeartHandshake,
  upload: Upload,
  puzzle: Puzzle,
  "file-text": FileText,
  settings: Settings,
  globe: Globe,
  users: Users,
  image: Image,
};

const SECTION_ORDER = ["overview", "content", "appearance", "system"] as const;

function resolveNavIcon(icon: unknown): typeof LayoutDashboard {
  if (typeof icon === "string") {
    return PLUGIN_ICON_MAP[icon] ?? Puzzle;
  }
  return (icon as typeof LayoutDashboard) || Puzzle;
}

export function useAdminShell() {
  const route = useRoute();
  const router = useRouter();
  const { t, locale, localeMenuItems, setLocale } = useAdminI18n();
  const isDark = ref(false);
  const mobileNavOpen = ref(false);
  const resourceManifests = ref<ResourceUiManifest[]>([]);
  const siteBrandName = ref(coreApi.peekSiteBootstrap()?.site.siteName || "Rin");

  const user = computed(() => sessionState.user);
  const isAdminUser = computed(() => user.value?.role === "admin");

  async function loadResourceManifests() {
    if (!sessionState.user) return;
    try {
      const res = await coreApi.getAdminResourcesManifest();
      resourceManifests.value = res.resources ?? [];
    } catch {
      // Ignore transient resource manifest errors
    }
  }

  let desktopMediaQuery: MediaQueryList | null = null;

  function handleEscapeKey(event: KeyboardEvent) {
    if (event.key === "Escape" && mobileNavOpen.value) {
      mobileNavOpen.value = false;
    }
  }

  function handleMediaChange(event: MediaQueryListEvent) {
    if (event.matches) {
      mobileNavOpen.value = false;
    }
  }

  watch(
    () => route.path,
    () => {
      mobileNavOpen.value = false;
    },
  );

  watch(
    [() => route.meta.featureId, hasLoadedModuleStates],
    ([featureId, loaded]) => {
      if (loaded && typeof featureId === "string" && featureId && !isModuleEnabled(featureId)) {
        void router.replace("/");
      }
    },
    { immediate: true },
  );

  onMounted(() => {
    isDark.value = document.documentElement.classList.contains("dark");
    void coreApi.ensureModuleStates();
    void coreApi
      .getSiteBootstrap()
      .then((res) => {
        if (res.site.siteName) siteBrandName.value = res.site.siteName;
      })
      .catch(() => {});
    void loadResourceManifests();
    void refreshSystemNotices(isAdminUser.value);
    window.addEventListener("keydown", handleEscapeKey);
    desktopMediaQuery = window.matchMedia("(min-width: 768px)");
    desktopMediaQuery.addEventListener("change", handleMediaChange);
  });

  onBeforeUnmount(() => {
    window.removeEventListener("keydown", handleEscapeKey);
    desktopMediaQuery?.removeEventListener("change", handleMediaChange);
  });

  function toggleDark() {
    isDark.value = !isDark.value;
    document.documentElement.classList.toggle("dark", isDark.value);
    try {
      localStorage.setItem("rin-theme-mode", isDark.value ? "dark" : "light");
    } catch {
      // Ignore storage errors
    }
  }

  watch(isAdminUser, (next, prev) => {
    if (next && !prev) void refreshSystemNotices(true);
  });
  watch(
    () => sessionState.user?.id,
    (id) => {
      if (id) void loadResourceManifests();
    },
  );
  watch(
    moduleStates,
    () => {
      if (sessionState.user) void loadResourceManifests();
    },
    { deep: true },
  );

  const isWideRoute = computed(() =>
    routeNavigationState.pending ? routeNavigationState.targetWide : Boolean(route.meta.wide),
  );
  const isFlushRoute = computed(() =>
    routeNavigationState.pending ? routeNavigationState.targetFlush : Boolean(route.meta.flush),
  );

  function resolveResourceLabel(r: ResourceUiManifest): string {
    const key = `adminResource.res_${r.pluginId}_${r.id}`;
    const translated = t(key);
    if (translated !== key) return translated;
    const ext = r as ResourceUiManifest & { i18n?: Record<string, string> };
    return ext.i18n?.[locale.value] ?? r.label;
  }

  const pageTitle = computed(() => {
    if (!routeNavigationState.pending && route.name === "plugin-resource") {
      const matched = resourceManifests.value.find(
        (r) =>
          r.pluginId === String(route.params.pluginId) && r.id === String(route.params.resourceId),
      );
      if (matched) return resolveResourceLabel(matched);
    }
    const key = routeNavigationState.pending
      ? routeNavigationState.targetTitleKey
      : route.meta.titleKey;
    return typeof key === "string" && key ? t(key as TranslationKey) : t("admin.dashboard");
  });

  function isNavActive(to: string): boolean {
    const currentPath = routeNavigationState.pending ? routeNavigationState.targetPath : route.path;
    return currentPath === to || (to !== "/" && currentPath.startsWith(`${to}/`));
  }

  const navSections = computed(() => {
    const toEntry = (item: (typeof adminNavItems.value)[number]) => ({
      to: item.to,
      label: item.labelKey ? t(item.labelKey as TranslationKey) : (item.label ?? item.id),
      icon: resolveNavIcon(item.icon),
      adminOnly: Boolean(item.adminOnly),
      order: item.order,
      ...(item.featureId ? { featureId: item.featureId as FeatureId } : {}),
    });

    const existingFeatureIds = new Set(
      adminNavItems.value.map((item) => item.featureId).filter((id): id is string => Boolean(id)),
    );
    const existingPaths = new Set(adminNavItems.value.map((item) => item.to));
    const autoResources = resourceManifests.value
      .filter((r) => {
        const targetPath = `/resources/${r.pluginId}/${r.id}`;
        return !existingPaths.has(targetPath) && !existingFeatureIds.has(r.pluginId);
      })
      .map((r) => ({
        to: `/resources/${r.pluginId}/${r.id}`,
        label: resolveResourceLabel(r),
        icon: resolveNavIcon(r.icon),
        adminOnly: false,
        order: r.navOrder ?? 100,
        featureId: r.pluginId as FeatureId,
        section: "content" as const,
      }));

    return SECTION_ORDER.flatMap((section) =>
      [
        ...adminNavItems.value
          .filter((item) => (item.section ?? "content") === section)
          .map(toEntry),
        ...autoResources.filter((item) => item.section === section),
      ].sort((a, b) => (a.order ?? 100) - (b.order ?? 100)),
    );
  });

  return {
    t,
    localeMenuItems,
    setLocale,
    isDark,
    mobileNavOpen,
    siteBrandName,
    user,
    isAdminUser,
    isWideRoute,
    isFlushRoute,
    pageTitle,
    navSections,
    isNavActive,
    toggleDark,
  };
}
