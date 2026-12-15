import { createRouter, createWebHistory } from "vue-router";
import { apiClient } from "../lib/api-client.ts";
import CommentsPage from "../pages/CommentsPage.vue";
import DashboardPage from "../pages/DashboardPage.vue";
import EntriesPage from "../pages/EntriesPage.vue";
import EntryEditorPage from "../pages/EntryEditorPage.vue";
import FriendsPage from "../pages/FriendsPage.vue";
import ImporterPage from "../pages/ImporterPage.vue";
import LoginPage from "../pages/LoginPage.vue";
import MediaPage from "../pages/MediaPage.vue";
import ModulesPage from "../pages/ModulesPage.vue";
import MomentsPage from "../pages/MomentsPage.vue";
import SettingsPage from "../pages/SettingsPage.vue";
import SetupPage from "../pages/SetupPage.vue";
import ThemesPage from "../pages/ThemesPage.vue";
import TokensPage from "../pages/TokensPage.vue";
import UsersPage from "../pages/UsersPage.vue";

export const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes: [
    { path: "/setup", component: SetupPage },
    { path: "/login", component: LoginPage },
    { path: "/", component: DashboardPage, meta: { requiresAuth: true } },
    { path: "/entries", component: EntriesPage, meta: { requiresAuth: true, entryType: "post" } },
    { path: "/entries/new", component: EntryEditorPage, meta: { requiresAuth: true } },
    { path: "/entries/:id", component: EntryEditorPage, meta: { requiresAuth: true } },
    { path: "/pages", component: EntriesPage, meta: { requiresAuth: true, entryType: "page" } },
    { path: "/moments", component: MomentsPage, meta: { requiresAuth: true } },
    { path: "/comments", component: CommentsPage, meta: { requiresAuth: true } },
    { path: "/friends", component: FriendsPage, meta: { requiresAuth: true } },
    { path: "/media", component: MediaPage, meta: { requiresAuth: true } },
    { path: "/importer", component: ImporterPage, meta: { requiresAuth: true } },
    { path: "/modules", component: ModulesPage, meta: { requiresAuth: true } },
    { path: "/themes", component: ThemesPage, meta: { requiresAuth: true } },
    { path: "/users", component: UsersPage, meta: { requiresAuth: true } },
    { path: "/tokens", component: TokensPage, meta: { requiresAuth: true } },
    { path: "/settings", component: SettingsPage, meta: { requiresAuth: true } },
    { path: "/:pathMatch(.*)*", redirect: "/" },
  ],
});

router.beforeEach(async (to) => {
  try {
    const status = await apiClient.getSetupStatus();
    if (!status.initialized) {
      return to.path === "/setup" ? true : "/setup";
    }
    if (to.path === "/setup") {
      return "/login";
    }
  } catch {
    // Allow navigation when status check fails transiently
  }

  if (to.meta.requiresAuth) {
    try {
      await apiClient.getMe();
      return true;
    } catch {
      return "/login";
    }
  }

  return true;
});
