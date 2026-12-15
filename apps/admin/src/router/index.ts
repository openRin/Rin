import { createRouter, createWebHistory } from "vue-router";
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
          meta: { entryType: "post", titleKey: "adminEntries.titlePosts" },
        },
        {
          path: "entries/new",
          component: () => import("../pages/EntryEditorPage.vue"),
          meta: { titleKey: "adminEditor.newEntry" },
        },
        {
          path: "entries/:id",
          component: () => import("../pages/EntryEditorPage.vue"),
          meta: { titleKey: "adminEditor.editEntry" },
        },
        {
          path: "pages",
          component: () => import("../pages/EntriesPage.vue"),
          meta: { entryType: "page", titleKey: "adminEntries.titlePages" },
        },
        {
          path: "moments",
          component: () => import("../pages/MomentsPage.vue"),
          meta: { titleKey: "adminMoments.title" },
        },
        {
          path: "comments",
          component: () => import("../pages/CommentsPage.vue"),
          meta: { titleKey: "adminComments.title" },
        },
        {
          path: "friends",
          component: () => import("../pages/FriendsPage.vue"),
          meta: { titleKey: "adminFriends.title" },
        },
        {
          path: "media",
          component: () => import("../pages/MediaPage.vue"),
          meta: { titleKey: "adminMedia.title" },
        },
        {
          path: "importer",
          component: () => import("../pages/ImporterPage.vue"),
          meta: { titleKey: "adminImporter.title" },
        },
        {
          path: "modules",
          component: () => import("../pages/ModulesPage.vue"),
          meta: { titleKey: "adminModules.title" },
        },
        {
          path: "themes",
          component: () => import("../pages/ThemesPage.vue"),
          meta: { titleKey: "adminThemes.title" },
        },
        {
          path: "users",
          component: () => import("../pages/UsersPage.vue"),
          meta: { titleKey: "adminUsers.title" },
        },
        {
          path: "tokens",
          component: () => import("../pages/TokensPage.vue"),
          meta: { titleKey: "adminTokens.title" },
        },
        {
          path: "settings",
          component: () => import("../pages/SettingsPage.vue"),
          meta: { titleKey: "adminSettings.title" },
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

  return true;
});
