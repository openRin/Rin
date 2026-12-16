import { createRouter, createWebHistory } from "vue-router";
import { apiClient } from "../lib/api-client.ts";
import { isModuleEnabled } from "../lib/modules.ts";
import { ensureCurrentUser, ensureSetupStatus } from "../lib/session.ts";

export const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes: [
    { path: "/setup", component: () => import("../pages/SetupPage.vue") },
    { path: "/login", component: () => import("../pages/LoginPage.vue") },
    {
      path: "/",
      component: () => import("../components/AdminShell.vue"),
      meta: { requiresAuth: true },
      children: [
        {
          path: "",
          component: () => import("../pages/DashboardPage.vue"),
          meta: { titleKey: "admin.dashboard" },
        },
        {
          path: "entries",
          component: () => import("../pages/EntriesPage.vue"),
          meta: { entryType: "post", titleKey: "admin.entries" },
        },
        {
          path: "entries/new",
          component: () => import("../pages/EntryEditorPage.vue"),
          meta: { titleKey: "adminEditor.newEntry", wide: true },
        },
        {
          path: "entries/:id",
          component: () => import("../pages/EntryEditorPage.vue"),
          meta: { titleKey: "adminEditor.editEntry", wide: true },
        },
        {
          path: "pages",
          component: () => import("../pages/EntriesPage.vue"),
          meta: { entryType: "page", titleKey: "admin.pages" },
        },
        {
          path: "moments",
          component: () => import("../pages/MomentsPage.vue"),
          meta: { titleKey: "admin.moments", featureId: "moments" },
        },
        {
          path: "comments",
          component: () => import("../pages/CommentsPage.vue"),
          meta: { titleKey: "admin.comments", featureId: "comments" },
        },
        {
          path: "friends",
          component: () => import("../pages/FriendsPage.vue"),
          meta: { titleKey: "admin.friends", featureId: "friends" },
        },
        {
          path: "media",
          component: () => import("../pages/MediaPage.vue"),
          meta: { titleKey: "admin.media" },
        },
        {
          path: "importer",
          component: () => import("../pages/ImporterPage.vue"),
          meta: { titleKey: "admin.importer", featureId: "importer" },
        },
        {
          path: "modules",
          component: () => import("../pages/ModulesPage.vue"),
          meta: { titleKey: "admin.modules" },
        },
        {
          path: "themes",
          component: () => import("../pages/ThemesPage.vue"),
          meta: { titleKey: "admin.themes" },
        },
        {
          path: "users",
          component: () => import("../pages/UsersPage.vue"),
          meta: { titleKey: "admin.users" },
        },
        {
          path: "tokens",
          component: () => import("../pages/TokensPage.vue"),
          meta: { titleKey: "admin.tokens" },
        },
        {
          path: "settings",
          component: () => import("../pages/SettingsPage.vue"),
          meta: { titleKey: "admin.settings" },
        },
      ],
    },
    { path: "/:pathMatch(.*)*", redirect: "/" },
  ],
});

router.beforeEach(async (to) => {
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
  }

  const featureId = to.meta.featureId;
  if (typeof featureId === "string" && featureId) {
    try {
      await apiClient.ensureModuleStates();
      if (!isModuleEnabled(featureId)) {
        return "/";
      }
    } catch {
      // Allow route if module check fails transiently; backend still enforces requireFeature
    }
  }

  return true;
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
