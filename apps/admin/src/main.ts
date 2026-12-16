import "./styles/main.less";
import { createApp } from "vue";
import App from "./App.vue";
import { attachAdminRouter, reconcileAdminPlugins } from "./lib/admin-kernel.ts";
import { moduleStates } from "./lib/modules.ts";
import { router } from "./router/index.ts";

attachAdminRouter(router);
void reconcileAdminPlugins(moduleStates.value).then(() => {
  const app = createApp(App);
  app.use(router);
  app.mount("#app");
});
