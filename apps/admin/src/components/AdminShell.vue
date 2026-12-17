<script setup lang="ts">
import {
  AdminSkeleton,
  adminNavItems,
  coreApi,
  hasLoadedModuleStates,
  isModuleEnabled,
  moduleStates,
  PluginSlot,
  refreshSystemNotices,
  sessionState,
  useAdminI18n,
} from "@openrin/admin-sdk";
import type { FeatureId } from "@openrin/contracts";
import type { ResourceUiManifest } from "@openrin/edge-core/resources";
import type { TranslationKey } from "@openrin/i18n";
import { RinButton, RinLocaleMenu, RinRow } from "@openrin/ui";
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
  Menu,
  MessageSquare,
  Moon,
  Puzzle,
  Radio,
  Server,
  Settings,
  Shield,
  Sparkles,
  Sun,
  Upload,
  Users,
  Webhook,
  X,
} from "lucide-vue-next";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { RouterLink, useRoute, useRouter } from "vue-router";
import { routeNavigationState } from "../router/index.ts";

const route = useRoute();
const router = useRouter();
const { t, locale, localeMenuItems, setLocale } = useAdminI18n();
const isDark = ref(false);
const mobileNavOpen = ref(false);
const resourceManifests = ref<ResourceUiManifest[]>([]);
const siteBrandName = ref(coreApi.peekSiteBootstrap()?.site.siteName || "Rin");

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

const user = computed(() => sessionState.user);
const isAdminUser = computed(() => user.value?.role === "admin");

watch(isAdminUser, (next, prev) => {
  if (next && !prev) {
    void refreshSystemNotices(true);
  }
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

function resolveNavIcon(icon: unknown): typeof LayoutDashboard {
  if (typeof icon === "string") {
    return PLUGIN_ICON_MAP[icon] ?? Puzzle;
  }
  return (icon as typeof LayoutDashboard) || Puzzle;
}

const SECTION_ORDER = ["overview", "content", "appearance", "system"] as const;

const navSections = computed<
  Array<{
    to: string;
    label: string;
    icon: typeof LayoutDashboard;
    adminOnly: boolean;
    featureId?: FeatureId;
    order?: number;
  }>
>(() => {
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
      ...adminNavItems.value.filter((item) => (item.section ?? "content") === section).map(toEntry),
      ...autoResources.filter((item) => item.section === section),
    ].sort((a, b) => (a.order ?? 100) - (b.order ?? 100)),
  );
});
</script>

<template>
  <div v-if="user" class="admin-shell">
    <Transition name="admin-drawer-fade">
      <div
        v-if="mobileNavOpen"
        class="admin-drawer-backdrop"
        aria-hidden="true"
        @click="mobileNavOpen = false"
      />
    </Transition>

    <aside class="admin-sidebar" :data-open="mobileNavOpen ? 'true' : undefined">
      <div class="admin-sidebar-header">
        <span class="admin-brand">{{ siteBrandName }}</span>
        <RinButton
          variant="ghost"
          size="sm"
          class="admin-mobile-only"
          :aria-label="t('common.closeMenu')"
          :title="t('common.closeMenu')"
          @click="mobileNavOpen = false"
        >
          <X :size="16" />
        </RinButton>
      </div>

      <nav class="admin-nav">
        <template v-for="item in navSections" :key="item.to">
          <RouterLink
            v-if="(!item.adminOnly || isAdminUser) && (!item.featureId || isModuleEnabled(item.featureId))"
            :to="item.to"
            class="admin-nav-link"
            :data-active="isNavActive(item.to) ? 'true' : undefined"
          >
            <component :is="item.icon" :size="16" />
            <span>{{ item.label }}</span>
          </RouterLink>
        </template>
      </nav>

      <PluginSlot
        name="sidebar:footer"
        :slot-props="{ closeMobileNav: () => { mobileNavOpen = false; } }"
      />
    </aside>

    <div class="admin-workspace">
      <div v-if="routeNavigationState.pending" class="admin-nav-progress" aria-hidden="true" />
      <header class="admin-topbar">
        <RinRow :gap="2" align="center" class="admin-topbar-title">
          <RinButton
            variant="ghost"
            size="sm"
            class="admin-mobile-only"
            :aria-label="t('common.openMenu')"
            :title="t('common.openMenu')"
            :aria-expanded="mobileNavOpen ? 'true' : 'false'"
            @click="mobileNavOpen = true"
          >
            <Menu :size="18" />
          </RinButton>
          <h1 class="rin-text" data-size="sm" data-weight="semibold" data-truncate="true">{{ pageTitle }}</h1>
        </RinRow>
        <RinRow :gap="2" align="center" style="flex-shrink: 0;">
          <PluginSlot name="header:actions" />
          <RinButton
            as="a"
            href="/"
            variant="secondary"
            size="sm"
            :title="t('admin.publicSite')"
            :aria-label="t('admin.publicSite')"
          >
            <Globe :size="14" />
            <span class="admin-topbar-site-label">{{ t("admin.publicSite") }}</span>
          </RinButton>
          <RinLocaleMenu :items="localeMenuItems" :aria-label="t('common.language')" @select="setLocale" />
          <RinButton
            variant="ghost"
            size="sm"
            :aria-label="isDark ? t('common.lightMode') : t('common.darkMode')"
            :title="isDark ? t('common.lightMode') : t('common.darkMode')"
            @click="toggleDark"
          >
            <Sun v-if="isDark" :size="16" />
            <Moon v-else :size="16" />
          </RinButton>
        </RinRow>
      </header>

      <main class="admin-main" :data-flush="isFlushRoute ? 'true' : undefined">
        <div
          class="admin-main-inner"
          :data-wide="isWideRoute || isFlushRoute ? 'true' : undefined"
          :data-flush="isFlushRoute ? 'true' : undefined"
        >
          <PluginSlot name="shell:notices" />
          <AdminSkeleton
            v-if="routeNavigationState.pending"
            :variant="routeNavigationState.targetSkeleton"
          />
          <RouterView v-else v-slot="{ Component, route: activeRoute }">
            <div :key="activeRoute.path" class="rin-route-view">
              <component :is="Component" />
            </div>
          </RouterView>
        </div>
      </main>
    </div>
  </div>
</template>

<style scoped>
.rin-route-view {
  animation: rin-route-enter 140ms cubic-bezier(0.22, 1, 0.36, 1);
}

@keyframes rin-route-enter {
  from {
    opacity: 0;
    transform: translateY(3px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

@media (prefers-reduced-motion: reduce) {
  .rin-route-view {
    animation: none;
  }
}
</style>
