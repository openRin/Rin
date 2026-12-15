import { createRouter, createWebHistory } from "vue-router";
import { apiClient } from "../lib/api-client.ts";
import DashboardPage from "../pages/DashboardPage.vue";
import LoginPage from "../pages/LoginPage.vue";
import SetupPage from "../pages/SetupPage.vue";

export const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes: [
    { path: "/setup", component: SetupPage },
    { path: "/login", component: LoginPage },
    { path: "/", component: DashboardPage, meta: { requiresAuth: true } },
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
