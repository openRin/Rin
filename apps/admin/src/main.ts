import "./styles/main.less";
import { createApp } from "vue";
import App from "./App.vue";
import { ADMIN_PLUGINS } from "./generated/plugins.ts";
import { installAdminPlugins } from "./lib/admin-plugins.ts";
import { useAdminI18n } from "./lib/i18n.ts";
import { router } from "./router/index.ts";

const app = createApp(App);
app.use(router);
installAdminPlugins(ADMIN_PLUGINS, {
  app,
  router,
  locale: useAdminI18n().locale,
});
app.mount("#app");
