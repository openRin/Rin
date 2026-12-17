import { defineServerPlugin } from "@openrin/plugin-kernel/server";

export const modulesServerPlugin = defineServerPlugin({
  id: "modules",
  name: "Modules & Plugins",
  description:
    "Manage built-in modules, community plugins, configuration, and GitHub App deployment",
  defaultEnabled: true,
  inject: { required: ["router"] },
  apply(ctx) {
    const router = ctx.require("router");
    ctx.onDispose(
      router.lazy("/v1/admin/plugins", () =>
        import("./deploy/plugin-deploy.ts").then((m) => m.createPluginDeployRoutes()),
      ),
    );
  },
});

export default modulesServerPlugin;
