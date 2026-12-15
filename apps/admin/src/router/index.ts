import { createRouter, createWebHistory } from "vue-router";
import { ensureCurrentUser, ensureSetupStatus } from "../lib/session.ts";

export const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes: [
    { path: "/setup", component: () => import("../pages/SetupPage.vue") },
    { path: "/login", component: () => import("../pages/LoginPage.vue") },
    {
      path: "/",
      component: () => import("../pages/DashboardPage.vue"),
      meta: { requiresAuth: true },
    },
    {
      path: "/entries",
      component: () => import("../pages/EntriesPage.vue"),
      meta: { requiresAuth: true, entryType: "post" },
    },
    {
      path: "/entries/new",
      component: () => import("../pages/EntryEditorPage.vue"),
      meta: { requiresAuth: true },
    },
    {
      path: "/entries/:id",
      component: () => import("../pages/EntryEditorPage.vue"),
      meta: { requiresAuth: true },
    },
    {
      path: "/pages",
      component: () => import("../pages/EntriesPage.vue"),
      meta: { requiresAuth: true, entryType: "page" },
    },
    {
      path: "/moments",
      component: () => import("../pages/MomentsPage.vue"),
      meta: { requiresAuth: true },
    },
    {
      path: "/comments",
      component: () => import("../pages/CommentsPage.vue"),
      meta: { requiresAuth: true },
    },
    {
      path: "/friends",
      component: () => import("../pages/FriendsPage.vue"),
      meta: { requiresAuth: true },
    },
    {
      path: "/media",
      component: () => import("../pages/MediaPage.vue"),
      meta: { requiresAuth: true },
    },
    {
      path: "/importer",
      component: () => import("../pages/ImporterPage.vue"),
      meta: { requiresAuth: true },
    },
    {
      path: "/modules",
      component: () => import("../pages/ModulesPage.vue"),
      meta: { requiresAuth: true },
    },
    {
      path: "/themes",
      component: () => import("../pages/ThemesPage.vue"),
      meta: { requiresAuth: true },
    },
    {
      path: "/users",
      component: () => import("../pages/UsersPage.vue"),
      meta: { requiresAuth: true },
    },
    {
      path: "/tokens",
      component: () => import("../pages/TokensPage.vue"),
      meta: { requiresAuth: true },
    },
    {
      path: "/settings",
      component: () => import("../pages/SettingsPage.vue"),
      meta: { requiresAuth: true },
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

  if (to.meta.requiresAuth) {
    const user = await ensureCurrentUser();
    if (!user) {
      return "/login";
    }
  }

  return true;
});
