import {
  coreApi,
  ensureCurrentUser,
  ensureSetupStatus,
  hasLoadedModuleStates,
  isModuleEnabled,
} from "@openrin/admin-sdk";
import { reactive } from "vue";
import { createRouter, createWebHistory } from "vue-router";
import AdminShell from "../components/AdminShell.vue";
import DashboardPage from "../pages/DashboardPage.vue";
import ModulesPage from "../pages/ModulesPage.vue";
import SettingsPage from "../pages/SettingsPage.vue";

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
      name: "admin-shell",
      component: AdminShell,
      meta: { requiresAuth: true },
      children: [
        {
          path: "",
          component: DashboardPage,
          meta: { titleKey: "admin.dashboard", skeleton: "dashboard" },
        },
        {
          path: "modules",
          component: ModulesPage,
          meta: { titleKey: "admin.modules", adminOnly: true, skeleton: "grid" },
        },
        {
          path: "settings",
          component: SettingsPage,
          meta: { titleKey: "admin.settings", adminOnly: true, skeleton: "form" },
        },
        {
          path: "resources/:pluginId/:resourceId",
          name: "plugin-resource",
          component: () => import("../pages/ResourcePage.vue"),
          meta: { skeleton: "list" },
        },
      ],
    },
    {
      path: "/:pathMatch(.*)*",
      name: "admin-fallback",
      component: AdminShell,
      meta: { requiresAuth: true },
    },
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
    if (!hasLoadedModuleStates.value) {
      await coreApi.ensureModuleStates().catch(() => {});
    }
    if (to.name === "admin-fallback") {
      const resolved = router.resolve(to.fullPath);
      if (resolved.name && resolved.name !== "admin-fallback") {
        return to.fullPath;
      }
      return "/";
    }
    if (to.matched.some((record) => record.meta.adminOnly) && user.role !== "admin") {
      return "/";
    }
  }

  const featureId = to.meta.featureId ?? to.params.pluginId;
  if (typeof featureId === "string" && featureId) {
    if (hasLoadedModuleStates.value) {
      if (!isModuleEnabled(featureId)) {
        return "/";
      }
    } else {
      void coreApi.ensureModuleStates().catch(() => {});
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
