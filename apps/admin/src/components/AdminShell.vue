<script setup lang="ts">
import type { UserDTO } from "@rin/contracts";
import { createTranslator } from "@rin/i18n";
import { RinBadge, RinButton } from "@rin/ui";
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

const props = withDefaults(
  defineProps<{
    user: UserDTO;
    title?: string;
  }>(),
  {
    title: "",
  },
);

const route = useRoute();
const router = useRouter();
const t = createTranslator("zh-CN");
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
  await router.replace("/login");
}

const isAdminUser = computed(() => props.user.role === "admin");

const navSections = computed(() => [
  { to: "/", label: t("admin.dashboard"), icon: LayoutDashboard, adminOnly: false, ready: true },
  { to: "/entries", label: t("admin.entries"), icon: FileText, adminOnly: false, ready: true },
  { to: "/pages", label: t("admin.pages"), icon: FolderKanban, adminOnly: false, ready: true },
  { to: "/moments", label: t("admin.moments"), icon: Sparkles, adminOnly: false, ready: true },
  {
    to: "/comments",
    label: t("admin.comments"),
    icon: MessageSquare,
    adminOnly: true,
    ready: true,
  },
  {
    to: "/friends",
    label: t("admin.friends"),
    icon: HeartHandshake,
    adminOnly: true,
    ready: true,
  },
  { to: "/media", label: t("admin.media"), icon: Image, adminOnly: false, ready: true },
  { to: "/importer", label: t("admin.importer"), icon: Upload, adminOnly: true, ready: true },
  { to: "/modules", label: t("admin.modules"), icon: Puzzle, adminOnly: true, ready: true },
  { to: "/themes", label: t("admin.themes"), icon: Palette, adminOnly: true, ready: true },
  { to: "/users", label: t("admin.users"), icon: Users, adminOnly: true, ready: true },
  { to: "/tokens", label: "API Tokens", icon: KeyRound, adminOnly: false, ready: true },
  { to: "/settings", label: t("admin.settings"), icon: Settings, adminOnly: true, ready: true },
]);
</script>

<template>
  <div class="min-h-screen flex bg-[var(--rin-bg)] text-[var(--rin-text)]">
    <aside class="w-60 shrink-0 border-r border-[var(--rin-border)] bg-[var(--rin-surface)] flex flex-col">
      <div class="h-14 px-4 border-b border-[var(--rin-border)] flex items-center justify-between">
        <span class="font-semibold text-sm tracking-tight">Rin Next</span>
        <RinBadge tone="muted">{{ IS_DETACHED_ADMIN ? "Detached" : "Embedded" }}</RinBadge>
      </div>

      <nav class="flex-1 p-3 space-y-1 overflow-y-auto">
        <template v-for="item in navSections" :key="item.to">
          <RouterLink
            v-if="!item.adminOnly || isAdminUser"
            :to="item.ready ? item.to : route.path"
            :class="[
              'w-full flex items-center justify-between px-3 py-2 rounded-[var(--rin-radius-md)] text-xs font-medium transition-colors',
              route.path === item.to
                ? 'bg-[var(--rin-surface-muted)] text-[var(--rin-text)]'
                : item.ready
                  ? 'text-[var(--rin-text-muted)] hover:bg-[var(--rin-surface-muted)] hover:text-[var(--rin-text)]'
                  : 'text-[var(--rin-text-muted)] opacity-50 pointer-events-none',
            ]"
          >
            <span class="flex items-center gap-2.5">
              <component :is="item.icon" class="w-4 h-4" />
              <span>{{ item.label }}</span>
            </span>
            <span v-if="!item.ready" class="text-[10px] uppercase tracking-wider opacity-70">Soon</span>
          </RouterLink>
        </template>
      </nav>

      <div class="p-3 border-t border-[var(--rin-border)] flex items-center justify-between gap-2">
        <div class="min-w-0">
          <div class="text-xs font-medium truncate">{{ props.user.displayName }}</div>
          <div class="text-[11px] text-[var(--rin-text-muted)] truncate">@{{ props.user.username }} · {{ props.user.role }}</div>
        </div>
        <RinButton variant="ghost" size="sm" @click="handleLogout" :title="t('auth.signOut')">
          <LogOut class="w-4 h-4" />
        </RinButton>
      </div>
    </aside>

    <div class="flex-1 flex flex-col min-w-0">
      <header class="h-14 px-6 border-b border-[var(--rin-border)] bg-[var(--rin-surface)] flex items-center justify-between">
        <h1 class="text-sm font-semibold">{{ props.title || t("admin.dashboard") }}</h1>
        <div class="flex items-center gap-2">
          <RinButton v-if="!IS_DETACHED_ADMIN" as="a" href="/" variant="secondary" size="sm">
            <Globe class="w-3.5 h-3.5" />
            <span>Public Site</span>
          </RinButton>
          <RinButton variant="ghost" size="sm" @click="toggleDark">
            <Sun v-if="isDark" class="w-4 h-4" />
            <Moon v-else class="w-4 h-4" />
          </RinButton>
        </div>
      </header>

      <main class="flex-1 p-6 max-w-5xl w-full mx-auto">
        <slot />
      </main>
    </div>
  </div>
</template>
