<script setup lang="ts">
import type { FeatureId } from "@openrin/contracts";
import type { TranslationKey } from "@openrin/i18n";
import {
  confirmDialog,
  RinButton,
  RinColumn,
  RinDropdownMenu,
  type RinDropdownMenuItem,
  RinLocaleMenu,
  RinRow,
} from "@openrin/ui";
import {
  FileText,
  FolderKanban,
  Globe,
  HeartHandshake,
  Image,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Menu,
  MessageSquare,
  Moon,
  Palette,
  Pencil,
  Puzzle,
  Settings,
  Sparkles,
  Sun,
  Upload,
  Users,
  X,
} from "lucide-vue-next";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { RouterLink, useRoute, useRouter } from "vue-router";
import { apiClient } from "../lib/api-client.ts";
import { useAdminI18n } from "../lib/i18n.ts";
import { isModuleEnabled } from "../lib/modules.ts";
import { clearSession, sessionState } from "../lib/session.ts";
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

onMounted(() => {
  isDark.value = document.documentElement.classList.contains("dark");
  void apiClient.ensureModuleStates();
  if (typeof window !== "undefined") {
    window.addEventListener("keydown", handleEscapeKey);
    desktopMediaQuery = window.matchMedia("(min-width: 768px)");
    desktopMediaQuery.addEventListener("change", handleMediaChange);
  }
});

onBeforeUnmount(() => {
  if (typeof window !== "undefined") {
    window.removeEventListener("keydown", handleEscapeKey);
  }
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
  await apiClient.logout();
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
const isWideRoute = computed(() => Boolean(route.meta.wide));
const roleLabel = computed(() => (user.value ? t(`adminUsers.role_${user.value.role}`) : ""));
const pageTitle = computed(() => {
  const key = route.meta.titleKey;
  return typeof key === "string" && key ? t(key as TranslationKey) : t("admin.dashboard");
});

function isNavActive(to: string): boolean {
  return route.path === to || (to !== "/" && route.path.startsWith(`${to}/`));
}

const navSections = computed<
  Array<{
    to: string;
    label: string;
    icon: typeof LayoutDashboard;
    adminOnly: boolean;
    featureId?: FeatureId;
  }>
>(() => [
  { to: "/", label: t("admin.dashboard"), icon: LayoutDashboard, adminOnly: false },
  { to: "/entries", label: t("admin.entries"), icon: FileText, adminOnly: false },
  { to: "/pages", label: t("admin.pages"), icon: FolderKanban, adminOnly: false },
  {
    to: "/moments",
    label: t("admin.moments"),
    icon: Sparkles,
    adminOnly: false,
    featureId: "moments",
  },
  {
    to: "/comments",
    label: t("admin.comments"),
    icon: MessageSquare,
    adminOnly: true,
    featureId: "comments",
  },
  {
    to: "/friends",
    label: t("admin.friends"),
    icon: HeartHandshake,
    adminOnly: true,
    featureId: "friends",
  },
  { to: "/media", label: t("admin.media"), icon: Image, adminOnly: false },
  {
    to: "/importer",
    label: t("admin.importer"),
    icon: Upload,
    adminOnly: true,
    featureId: "importer",
  },
  { to: "/modules", label: t("admin.modules"), icon: Puzzle, adminOnly: true },
  { to: "/themes", label: t("admin.themes"), icon: Palette, adminOnly: true },
  { to: "/users", label: t("admin.users"), icon: Users, adminOnly: true },
  { to: "/tokens", label: t("admin.tokens"), icon: KeyRound, adminOnly: false },
  { to: "/settings", label: t("admin.settings"), icon: Settings, adminOnly: true },
]);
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
            <img v-if="user.avatarUrl" :src="user.avatarUrl" :alt="user.displayName" />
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
          <RouterView v-slot="{ Component, route: activeRoute }">
            <Transition name="rin-content" mode="out-in">
              <div :key="activeRoute.path" class="rin-route-view">
                <component :is="Component" />
              </div>
            </Transition>
          </RouterView>
        </div>
      </main>
    </div>
  </div>
</template>

<style scoped>
.rin-content-enter-active,
.rin-content-leave-active {
  transition:
    opacity 140ms cubic-bezier(0.22, 1, 0.36, 1),
    transform 140ms cubic-bezier(0.22, 1, 0.36, 1);
}

.rin-content-enter-from {
  opacity: 0;
  transform: translateY(4px);
}

.rin-content-leave-to {
  opacity: 0;
  transform: translateY(-2px);
}

@media (prefers-reduced-motion: reduce) {
  .rin-content-enter-active,
  .rin-content-leave-active {
    transition: none;
  }
}
</style>
