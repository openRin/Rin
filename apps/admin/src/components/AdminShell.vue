<script setup lang="ts">
import type { TranslationKey } from "@rin/i18n";
import { RinButton, RinColumn, RinLocaleMenu, RinRow } from "@rin/ui";
import {
  FileText,
  FolderKanban,
  Globe,
  HeartHandshake,
  Image,
  KeyRound,
  LayoutDashboard,
  LogOut,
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
} from "lucide-vue-next";
import { computed, onMounted, ref } from "vue";
import { RouterLink, useRoute, useRouter } from "vue-router";
import { apiClient } from "../lib/api-client.ts";
import { useAdminI18n } from "../lib/i18n.ts";
import { clearSession, sessionState } from "../lib/session.ts";
import ProfileDialog from "./ProfileDialog.vue";

const route = useRoute();
const router = useRouter();
const { t, localeMenuItems, setLocale } = useAdminI18n();
const isDark = ref(false);
const profileOpen = ref(false);

onMounted(() => {
  isDark.value = document.documentElement.classList.contains("dark");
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
  await apiClient.logout();
  clearSession();
  await router.replace("/login");
}

const user = computed(() => sessionState.user);
const isAdminUser = computed(() => user.value?.role === "admin");
const roleLabel = computed(() => (user.value ? t(`adminUsers.role_${user.value.role}`) : ""));
const pageTitle = computed(() => {
  const key = route.meta.titleKey;
  return typeof key === "string" && key ? t(key as TranslationKey) : t("admin.dashboard");
});

function isNavActive(to: string): boolean {
  return route.path === to || (to !== "/" && route.path.startsWith(`${to}/`));
}

const navSections = computed(() => [
  { to: "/", label: t("admin.dashboard"), icon: LayoutDashboard, adminOnly: false },
  { to: "/entries", label: t("admin.entries"), icon: FileText, adminOnly: false },
  { to: "/pages", label: t("admin.pages"), icon: FolderKanban, adminOnly: false },
  { to: "/moments", label: t("admin.moments"), icon: Sparkles, adminOnly: false },
  { to: "/comments", label: t("admin.comments"), icon: MessageSquare, adminOnly: true },
  { to: "/friends", label: t("admin.friends"), icon: HeartHandshake, adminOnly: true },
  { to: "/media", label: t("admin.media"), icon: Image, adminOnly: false },
  { to: "/importer", label: t("admin.importer"), icon: Upload, adminOnly: true },
  { to: "/modules", label: t("admin.modules"), icon: Puzzle, adminOnly: true },
  { to: "/themes", label: t("admin.themes"), icon: Palette, adminOnly: true },
  { to: "/users", label: t("admin.users"), icon: Users, adminOnly: true },
  { to: "/tokens", label: t("admin.tokens"), icon: KeyRound, adminOnly: false },
  { to: "/settings", label: t("admin.settings"), icon: Settings, adminOnly: true },
]);
</script>

<template>
  <div v-if="user" class="admin-shell">
    <aside class="admin-sidebar">
      <div class="admin-sidebar-header">
        <span class="admin-brand">Rin</span>
      </div>

      <nav class="admin-nav">
        <template v-for="item in navSections" :key="item.to">
          <RouterLink
            v-if="!item.adminOnly || isAdminUser"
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
          @click="profileOpen = true"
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
        <RinButton variant="ghost" size="sm" @click="handleLogout" :title="t('auth.signOut')">
          <LogOut :size="15" />
        </RinButton>
      </div>
      <ProfileDialog v-model:open="profileOpen" />
    </aside>

    <div class="admin-workspace">
      <header class="admin-topbar">
        <h1 class="rin-text" data-size="sm" data-weight="semibold">{{ pageTitle }}</h1>
        <RinRow :gap="2" align="center">
          <RinButton as="a" href="/" variant="secondary" size="sm">
            <Globe :size="14" />
            <span>{{ t("admin.publicSite") }}</span>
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
        <RouterView v-slot="{ Component, route: activeRoute }">
          <Transition name="rin-content" mode="out-in">
            <div :key="activeRoute.path" class="rin-route-view">
              <component :is="Component" />
            </div>
          </Transition>
        </RouterView>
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
