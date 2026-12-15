<script setup lang="ts">
import type { TranslationKey } from "@rin/i18n";
import { RinBadge, RinButton, RinLocaleMenu } from "@rin/ui";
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
  Puzzle,
  Settings,
  Sparkles,
  Sun,
  Upload,
  Users,
} from "lucide-vue-next";
import { computed, onMounted, ref } from "vue";
import { RouterLink, useRoute, useRouter } from "vue-router";
import { apiClient, IS_DETACHED_ADMIN } from "../lib/api-client.ts";
import { useAdminI18n } from "../lib/i18n.ts";
import { clearSession, sessionState } from "../lib/session.ts";

const route = useRoute();
const router = useRouter();
const { t, localeMenuItems, setLocale } = useAdminI18n();
const isDark = ref(false);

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
  <div v-if="user" class="min-h-screen flex bg-[var(--rin-bg)] text-[var(--rin-text)]">
    <aside class="w-60 shrink-0 border-r border-[var(--rin-border)] bg-[var(--rin-surface)] flex flex-col">
      <div class="h-14 px-4 border-b border-[var(--rin-border)] flex items-center justify-between">
        <span class="font-semibold text-sm tracking-tight">Rin</span>
        <RinBadge tone="muted">{{ IS_DETACHED_ADMIN ? t("admin.detachedBadge") : t("admin.embeddedBadge") }}</RinBadge>
      </div>

      <nav class="flex-1 p-3 space-y-1 overflow-y-auto">
        <template v-for="item in navSections" :key="item.to">
          <RouterLink
            v-if="!item.adminOnly || isAdminUser"
            :to="item.to"
            :class="[
              'w-full flex items-center gap-2.5 px-3 py-2 rounded-[var(--rin-radius-md)] text-xs font-medium transition-colors',
              isNavActive(item.to)
                ? 'bg-[var(--rin-surface-muted)] text-[var(--rin-text)]'
                : 'text-[var(--rin-text-muted)] hover:bg-[var(--rin-surface-muted)] hover:text-[var(--rin-text)]',
            ]"
          >
            <component :is="item.icon" class="w-4 h-4" />
            <span>{{ item.label }}</span>
          </RouterLink>
        </template>
      </nav>

      <div class="p-3 border-t border-[var(--rin-border)] flex items-center justify-between gap-2">
        <div class="min-w-0">
          <div class="text-xs font-medium truncate">{{ user.displayName }}</div>
          <div class="text-[11px] text-[var(--rin-text-muted)] truncate">@{{ user.username }} · {{ roleLabel }}</div>
        </div>
        <RinButton variant="ghost" size="sm" @click="handleLogout" :title="t('auth.signOut')">
          <LogOut class="w-4 h-4" />
        </RinButton>
      </div>
    </aside>

    <div class="flex-1 flex flex-col min-w-0">
      <header class="h-14 px-6 border-b border-[var(--rin-border)] bg-[var(--rin-surface)] flex items-center justify-between">
        <h1 class="text-sm font-semibold">{{ pageTitle }}</h1>
        <div class="flex items-center gap-1.5">
          <RinButton v-if="!IS_DETACHED_ADMIN" as="a" href="/" variant="secondary" size="sm">
            <Globe class="w-3.5 h-3.5" />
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
            <Sun v-if="isDark" class="w-4 h-4" />
            <Moon v-else class="w-4 h-4" />
          </RinButton>
        </div>
      </header>

      <main class="flex-1 p-6 max-w-5xl w-full mx-auto">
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
