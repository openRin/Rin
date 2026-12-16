import { reactive } from "vue";
import { createRouter, createWebHistory } from "vue-router";
import AdminShell from "../components/AdminShell.vue";
import { apiClient } from "../lib/api-client.ts";
import { hasLoadedModuleStates, isModuleEnabled } from "../lib/modules.ts";
import { ensureCurrentUser, ensureSetupStatus } from "../lib/session.ts";
import CommentsPage from "../pages/CommentsPage.vue";
import DashboardPage from "../pages/DashboardPage.vue";
import EntriesPage from "../pages/EntriesPage.vue";
import FriendsPage from "../pages/FriendsPage.vue";
import ImporterPage from "../pages/ImporterPage.vue";
import MediaPage from "../pages/MediaPage.vue";
import ModulesPage from "../pages/ModulesPage.vue";
import MomentsPage from "../pages/MomentsPage.vue";
import SettingsPage from "../pages/SettingsPage.vue";
import ThemesPage from "../pages/ThemesPage.vue";
import TokensPage from "../pages/TokensPage.vue";
import UsersPage from "../pages/UsersPage.vue";

export type RouteSkeletonVariant = "list" | "grid" | "dashboard" | "form" | "editor" | "inline";

export const routeNavigationState = reactive({
  pending: false,
  targetPath: "",
  targetTitleKey: "",
  targetWide: false,
  targetSkeleton: "list" as RouteSkeletonVariant,
});

export const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes: [
    { path: "/setup", component: () => import("../pages/SetupPage.vue") },
    { path: "/login", component: () => import("../pages/LoginPage.vue") },
    {
      path: "/",
      component: AdminShell,
      meta: { requiresAuth: true },
      children: [
        {
          path: "",
          component: DashboardPage,
          meta: { titleKey: "admin.dashboard", skeleton: "dashboard" },
        },
        {
          path: "entries",
          component: EntriesPage,
          meta: { entryType: "post", titleKey: "admin.entries", skeleton: "list" },
        },
        {
          path: "entries/new",
          component: () => import("../pages/EntryEditorPage.vue"),
          meta: { titleKey: "adminEditor.newEntry", wide: true, skeleton: "editor" },
        },
        {
          path: "entries/:id",
          component: () => import("../pages/EntryEditorPage.vue"),
          meta: { titleKey: "adminEditor.editEntry", wide: true, skeleton: "editor" },
        },
        {
          path: "pages",
          component: EntriesPage,
          meta: { entryType: "page", titleKey: "admin.pages", skeleton: "list" },
        },
        {
          path: "moments",
          component: MomentsPage,
          meta: { titleKey: "admin.moments", featureId: "moments", skeleton: "list" },
        },
        {
          path: "comments",
          component: CommentsPage,
          meta: {
            titleKey: "admin.comments",
            featureId: "comments",
            adminOnly: true,
            skeleton: "list",
          },
        },
        {
          path: "friends",
          component: FriendsPage,
          meta: {
            titleKey: "admin.friends",
            featureId: "friends",
            adminOnly: true,
            skeleton: "grid",
          },
        },
        {
          path: "media",
          component: MediaPage,
          meta: { titleKey: "admin.media", skeleton: "grid" },
        },
        {
          path: "importer",
          component: ImporterPage,
          meta: {
            titleKey: "admin.importer",
            featureId: "importer",
            adminOnly: true,
            skeleton: "form",
          },
        },
        {
          path: "modules",
          component: ModulesPage,
          meta: { titleKey: "admin.modules", adminOnly: true, skeleton: "grid" },
        },
        {
          path: "themes",
          component: ThemesPage,
          meta: { titleKey: "admin.themes", adminOnly: true, skeleton: "form" },
        },
        {
          path: "users",
          component: UsersPage,
          meta: { titleKey: "admin.users", adminOnly: true, skeleton: "list" },
        },
        {
          path: "tokens",
          component: TokensPage,
          meta: { titleKey: "admin.tokens", skeleton: "list" },
        },
        {
          path: "settings",
          component: SettingsPage,
          meta: { titleKey: "admin.settings", adminOnly: true, skeleton: "form" },
        },
      ],
    },
    { path: "/:pathMatch(.*)*", redirect: "/" },
  ],
});

router.beforeEach(async (to) => {
  routeNavigationState.pending = true;
  routeNavigationState.targetPath = to.path;
  routeNavigationState.targetTitleKey =
    typeof to.meta.titleKey === "string" ? to.meta.titleKey : "";
  routeNavigationState.targetWide = Boolean(to.meta.wide);
  routeNavigationState.targetSkeleton =
    (to.meta.skeleton as RouteSkeletonVariant | undefined) ?? "list";

  try {
    const initialized = await ensureSetupStatus();
    if (!initialized) {
      return to.path === "/setup" ? true : "/setup";
    }
    if (to.path === "/setup") {
      return "/login";
    }
  } catch {
    // Allow navigation when status check fails transiently
  }

  if (to.matched.some((record) => record.meta.requiresAuth)) {
    const user = await ensureCurrentUser();
    if (!user) {
      return "/login";
    }
    if (to.matched.some((record) => record.meta.adminOnly) && user.role !== "admin") {
      return "/";
    }
  }

  const featureId = to.meta.featureId;
  if (typeof featureId === "string" && featureId) {
    if (hasLoadedModuleStates.value) {
      if (!isModuleEnabled(featureId)) {
        return "/";
      }
    } else {
      void apiClient.ensureModuleStates().catch(() => {});
    }
  }

  return true;
});

router.afterEach(() => {
  routeNavigationState.pending = false;
});

const CHUNK_RELOAD_KEY = "rin:admin-chunk-reload";

function isChunkLoadError(err: unknown): boolean {
  const message =
    err instanceof Error ? `${err.name}: ${err.message}` : typeof err === "string" ? err : "";
  return (
    message.includes("Failed to fetch dynamically imported module") ||
    message.includes("Importing a module script failed") ||
    message.includes("error loading dynamically imported module") ||
    message.includes("Unable to preload CSS") ||
    message.includes("ChunkLoadError")
  );
}

function recoverFromStaleChunk(fullPath: string): void {
  const base = import.meta.env.BASE_URL.replace(/\/+$/, "");
  const cleanPath = fullPath.startsWith("/") ? fullPath : `/${fullPath}`;
  const targetUrl = `${base}${cleanPath}` || "/";
  try {
    const raw = window.sessionStorage.getItem(CHUNK_RELOAD_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { url?: string; at?: number };
      if (
        parsed.url === targetUrl &&
        typeof parsed.at === "number" &&
        Date.now() - parsed.at < 15_000
      ) {
        return;
      }
    }
    window.sessionStorage.setItem(
      CHUNK_RELOAD_KEY,
      JSON.stringify({ url: targetUrl, at: Date.now() }),
    );
  } catch {
    // Proceed even if sessionStorage is unavailable
  }
  window.location.assign(targetUrl);
}

router.onError((error, to) => {
  routeNavigationState.pending = false;
  if (isChunkLoadError(error)) {
    recoverFromStaleChunk(to.fullPath);
  }
});

if (typeof window !== "undefined") {
  window.addEventListener("vite:preloadError", (event) => {
    event.preventDefault();
    recoverFromStaleChunk(router.currentRoute.value.fullPath);
  });
}
