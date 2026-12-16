<script setup lang="ts">
import {
  AdminSkeleton,
  adminNavItems,
  clearSession,
  coreApi,
  hasLoadedModuleStates,
  isModuleEnabled,
  openRenderUpgradePrompt,
  PluginSlot,
  refreshSystemNotices,
  renderVersionState,
  sessionState,
  useAdminI18n,
} from "@openrin/admin-sdk";
import type { FeatureId } from "@openrin/contracts";
import type { TranslationKey } from "@openrin/i18n";
import {
  confirmDialog,
  RinButton,
  RinColumn,
  RinDropdownMenu,
  type RinDropdownMenuItem,
  RinImage,
  RinLocaleMenu,
  RinRow,
} from "@openrin/ui";
import {
  FileText,
  Globe,
  HeartHandshake,
  Image,
  LayoutDashboard,
  LogOut,
  Menu,
  MessageSquare,
  Moon,
  Pencil,
  Puzzle,
  RefreshCw,
  Settings,
  Sparkles,
  Sun,
  Upload,
  Users,
  X,
} from "lucide-vue-next";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { RouterLink, useRoute, useRouter } from "vue-router";
import { routeNavigationState } from "../router/index.ts";
import AdminSystemNotices from "./AdminSystemNotices.vue";
import ProfileDialog from "./ProfileDialog.vue";

const route = useRoute();
const router = useRouter();
const { t, localeMenuItems, setLocale } = useAdminI18n();
const isDark = ref(false);
const profileOpen = ref(false);
const mobileNavOpen = ref(false);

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

async function handleLogout() {
  const ok = await confirmDialog({
    title: t("adminConfirm.signOutTitle"),
    description: t("adminConfirm.signOutDesc"),
    confirmLabel: t("auth.signOut"),
    cancelLabel: t("common.cancel"),
    tone: "danger",
  });
  if (!ok) return;
  await coreApi.logout();
  clearSession();
  await router.replace("/login");
}

const userMenuItems = computed<RinDropdownMenuItem[]>(() => [
  {
    id: "profile",
    label: t("adminProfile.title"),
    icon: Pencil,
    onSelect: () => {
      mobileNavOpen.value = false;
      profileOpen.value = true;
    },
  },
  {
    id: "logout",
    label: t("auth.signOut"),
    icon: LogOut,
    tone: "danger",
    onSelect: () => {
      void handleLogout();
    },
  },
]);

const user = computed(() => sessionState.user);
const isAdminUser = computed(() => user.value?.role === "admin");

watch(isAdminUser, (next, prev) => {
  if (next && !prev) {
    void refreshSystemNotices(true);
  }
});
const isWideRoute = computed(() =>
  routeNavigationState.pending ? routeNavigationState.targetWide : Boolean(route.meta.wide),
);
const roleLabel = computed(() => (user.value ? t(`adminUsers.role_${user.value.role}`) : ""));
const pageTitle = computed(() => {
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

  const contentItems = adminNavItems.value
    .filter((item) => (item.section ?? "content") === "content")
    .map(toEntry)
    .sort((a, b) => (a.order ?? 100) - (b.order ?? 100));

  const appearanceItems = adminNavItems.value
    .filter((item) => item.section === "appearance")
    .map(toEntry)
    .sort((a, b) => (a.order ?? 100) - (b.order ?? 100));

  const systemItems = [
    { to: "/modules", label: t("admin.modules"), icon: Puzzle, adminOnly: true, order: 10 },
    ...adminNavItems.value.filter((item) => item.section === "system").map(toEntry),
    { to: "/settings", label: t("admin.settings"), icon: Settings, adminOnly: true, order: 40 },
  ].sort((a, b) => (a.order ?? 100) - (b.order ?? 100));

  return [
    { to: "/", label: t("admin.dashboard"), icon: LayoutDashboard, adminOnly: false },
    ...contentItems,
    ...appearanceItems,
    ...systemItems,
  ];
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
        <span class="admin-brand">Rin</span>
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

      <div class="admin-sidebar-footer">
        <button
          type="button"
          class="admin-profile-trigger"
          :title="t('adminProfile.title')"
          @click="mobileNavOpen = false; profileOpen = true"
        >
          <span class="rin-avatar" data-size="sm">
            <RinImage v-if="user.avatarUrl" :src="user.avatarUrl" :alt="user.displayName" size="xs" />
            <span v-else>{{ (user.displayName || user.username).slice(0, 1).toUpperCase() }}</span>
          </span>
          <RinColumn :gap="0" class="admin-user-meta">
            <span class="rin-text" data-size="xs" data-weight="medium" data-truncate="true">{{ user.displayName }}</span>
            <span class="rin-text" data-size="xs" data-tone="muted" data-truncate="true">@{{ user.username }} · {{ roleLabel }}</span>
          </RinColumn>
          <Pencil :size="13" class="admin-profile-trigger-icon" />
        </button>
        <RinDropdownMenu :items="userMenuItems" align="end" :aria-label="t('common.moreActions')" />
      </div>
      <ProfileDialog v-model:open="profileOpen" />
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
            v-if="renderVersionState.outdatedCount > 0 && !renderVersionState.promptOpen"
            variant="secondary"
            size="sm"
            :title="t('adminEntries.rerenderStale')"
            @click="openRenderUpgradePrompt"
          >
            <RefreshCw :size="14" />
            <span>{{ t("adminEntries.renderUpgradeChip", { count: renderVersionState.outdatedCount }) }}</span>
          </RinButton>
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

      <main class="admin-main">
        <div class="admin-main-inner" :data-wide="isWideRoute ? 'true' : undefined">
          <AdminSystemNotices />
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
