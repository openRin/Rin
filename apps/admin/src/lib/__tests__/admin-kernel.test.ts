import { describe, expect, it } from "bun:test";
import { defineAdminPlugin } from "@openrin/plugin-kernel/admin";
import { createMemoryHistory, createRouter } from "vue-router";
import { BUILTIN_ADMIN_PLUGINS } from "../../plugins/builtin.ts";
import { createAdminPluginHost } from "../admin-kernel.ts";

describe("AdminPluginHost", () => {
  it("mounts and disposes nav items, slots, routes, and messages cleanly", async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        {
          path: "/",
          name: "admin-shell",
          component: { template: "<div />" },
          children: [{ path: "", name: "dashboard", component: { template: "<div />" } }],
        },
      ],
    });

    const host = createAdminPluginHost([
      ...BUILTIN_ADMIN_PLUGINS,
      {
        id: "demo-plugin",
        load: () =>
          defineAdminPlugin({
            id: "demo-plugin",
            inject: ["admin"],
            apply(ctx) {
              const admin = ctx.require("admin");
              ctx.onDispose(
                admin.addNavItem({
                  id: "demo-plugin",
                  to: "/demo",
                  labelKey: "demo.title",
                  icon: "sparkles",
                  featureId: "demo-plugin",
                  order: 25,
                }),
              );
              ctx.onDispose(
                admin.addRoute({
                  name: "demo",
                  path: "demo",
                  component: { template: "<div>demo</div>" },
                  meta: { featureId: "demo-plugin" },
                }),
              );
              ctx.onDispose(
                admin.addMessages("en", {
                  "demo.title": "Demo {{name}}",
                }),
              );
            },
          }),
      },
    ]);
    host.attachRouter(router);

    await host.reconcile({
      comments: true,
      moments: true,
      friends: false,
      importer: false,
      "analytics-insights": true,
      "ai-summary": true,
      tags: true,
      search: true,
      analytics: true,
      mcp: true,
      "demo-plugin": true,
    });

    expect(host.navItems.value.some((i) => i.to === "/comments")).toBe(true);
    expect(host.navItems.value.some((i) => i.to === "/moments")).toBe(true);
    expect(host.navItems.value.some((i) => i.to === "/friends")).toBe(false);
    expect(host.navItems.value.some((i) => i.to === "/demo")).toBe(true);
    expect(host.getSlotItems("dashboard:widgets").length).toBe(1);
    expect(host.getSlotItems("editor:actions").length).toBe(1);
    expect(router.hasRoute("plugin:comments")).toBe(true);
    expect(router.hasRoute("plugin:demo")).toBe(true);
    expect(host.lookupMessage("en", "demo.title")).toBe("Demo {{name}}");

    // Navigate to /demo, then disable demo-plugin -> auto-redirect to /
    await router.push("/demo");
    expect(router.currentRoute.value.path).toBe("/demo");

    await host.reconcile({
      comments: false,
      moments: true,
      friends: false,
      importer: false,
      "analytics-insights": false,
      "ai-summary": false,
      tags: true,
      search: true,
      analytics: true,
      mcp: true,
      "demo-plugin": false,
    });

    expect(host.navItems.value.some((i) => i.to === "/comments")).toBe(false);
    expect(host.navItems.value.some((i) => i.to === "/demo")).toBe(false);
    expect(router.hasRoute("plugin:comments")).toBe(false);
    expect(router.hasRoute("plugin:demo")).toBe(false);
    expect(host.getSlotItems("dashboard:widgets").length).toBe(0);
    expect(host.getSlotItems("editor:actions").length).toBe(0);
    expect(host.lookupMessage("en", "demo.title")).toBeUndefined();
    expect(router.currentRoute.value.path).toBe("/");

    // Declarative resource nav items appear when enabled and filter out when disabled
    host.setResourceManifests([
      {
        pluginId: "friends",
        id: "links",
        label: "Friends Links",
        navOrder: 45,
        permission: "site:manage",
        primaryKey: "id",
        columns: [],
        filters: [],
        actions: [],
      },
    ]);
    await host.reconcile({
      comments: false,
      moments: false,
      friends: true,
      importer: false,
      "analytics-insights": false,
      "ai-summary": false,
      tags: false,
      search: false,
      analytics: false,
      mcp: false,
      "demo-plugin": false,
    });
    expect(host.resourceNavItems.value.map((r) => r.id)).toEqual(["links"]);

    await host.reconcile({
      comments: false,
      moments: false,
      friends: false,
      importer: false,
      "analytics-insights": false,
      "ai-summary": false,
      tags: false,
      search: false,
      analytics: false,
      mcp: false,
      "demo-plugin": false,
    });
    expect(host.resourceNavItems.value.length).toBe(0);
  });
});
