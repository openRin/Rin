import "./styles/main.less";
import {
  attachAdminRouter,
  initAdminPluginHost,
  moduleStates,
  reconcileAdminPlugins,
} from "@openrin/admin-sdk";
import { createApp } from "vue";
import App from "./App.vue";
import { BUNDLED_ADMIN_PLUGINS } from "./generated/plugins.ts";
import { router } from "./router/index.ts";

initAdminPluginHost(BUNDLED_ADMIN_PLUGINS);
attachAdminRouter(router);
void reconcileAdminPlugins(moduleStates.value).then(() => {
  const app = createApp(App);
  app.use(router);
  app.mount("#app");
});
