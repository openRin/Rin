import { describe, expect, it } from "bun:test";
import { defineAdminPlugin } from "@openrin/plugin-kernel/admin";
import { FileText } from "lucide-vue-next";
import { effect } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { createAdminPluginHost } from "../lib/admin-kernel.ts";

describe("AdminPluginHost", () => {
  it("mounts and disposes nav items, slots, routes, messages, and services cleanly", async () => {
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

    const DummyWidget = { template: "<div>widget</div>" };
    const DummySettings = { template: "<div>settings</div>" };
    const DummyPicker = { template: "<div>picker</div>" };
    let injectedPicker: unknown = null;

    const host = createAdminPluginHost([
      {
        id: "media",
        load: () =>
          defineAdminPlugin({
            id: "media",
            inject: ["admin"],
            apply(ctx) {
              ctx.provide("media", { ImagePickerDialog: DummyPicker });
            },
          }),
      },
      {
        id: "demo-plugin",
        load: () =>
          defineAdminPlugin({
            id: "demo-plugin",
            inject: { required: ["admin"], optional: ["media"] },
            apply(ctx) {
              const admin = ctx.require("admin");
              ctx.onDispose(
                admin.addNavItem({
                  id: "demo-plugin",
                  to: "/demo",
                  labelKey: "demo.title",
                  icon: FileText,
                  section: "content",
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
                admin.addSlot("dashboard:widgets", {
                  id: "demo-widget",
                  component: DummyWidget,
                  order: 10,
                }),
              );
              ctx.onDispose(
                admin.addSlot("settings:sections", {
                  id: "demo-settings",
                  component: DummySettings,
                  order: 20,
                }),
              );
              ctx.onDispose(
                admin.addMessages("en", {
                  "demo.title": "Demo {{name}}",
                }),
              );
              ctx.inject(["media"], (mediaCtx) => {
                injectedPicker = mediaCtx.require("media").ImagePickerDialog;
                mediaCtx.onDispose(() => {
                  injectedPicker = null;
                });
              });
            },
          }),
      },
    ]);

    await host.reconcile({
      media: true,
      "demo-plugin": true,
    });

    // Attach router AFTER reconcile to verify route replay
    host.attachRouter(router);

    expect(host.navItems.value.some((i) => i.to === "/demo")).toBe(true);
    expect(host.navItems.value.find((i) => i.id === "demo-plugin")?.icon).toBe(FileText);
    expect(host.getSlotItems("dashboard:widgets").length).toBe(1);
    expect(host.getSlotItems("settings:sections").length).toBe(1);
    expect(router.hasRoute("demo")).toBe(true);
    expect(host.lookupMessage("en", "demo.title")).toBe("Demo {{name}}");
    expect(injectedPicker).toBe(DummyPicker);

    // Navigate to /demo, then disable demo-plugin -> auto-redirect to /
    await router.push("/demo");
    expect(router.currentRoute.value.path).toBe("/demo");

    await host.reconcile({
      media: false,
      "demo-plugin": false,
    });

    expect(host.navItems.value.some((i) => i.to === "/demo")).toBe(false);
    expect(host.getSlotItems("dashboard:widgets").length).toBe(0);
    expect(host.getSlotItems("settings:sections").length).toBe(0);
    expect(router.hasRoute("demo")).toBe(false);
    expect(router.currentRoute.value.path).toBe("/");
    expect(injectedPicker).toBe(null);
  });

  it("batches reactive ref flushes during reconcile and skips unchanged warm reconciles", async () => {
    const entries = Array.from({ length: 8 }, (_, idx) => ({
      id: `p-${idx}`,
      load: () =>
        defineAdminPlugin({
          id: `p-${idx}`,
          inject: ["admin"],
          apply(ctx) {
            const admin = ctx.require("admin");
            ctx.onDispose(
              admin.addNavItem({
                id: `nav-${idx}`,
                to: `/p-${idx}`,
                label: `P${idx}`,
                icon: FileText,
                section: "content",
                order: idx,
              }),
            );
          },
        }),
    }));

    const host = createAdminPluginHost(entries);
    let reactiveRuns = 0;
    effect(() => {
      void host.navItems.value;
      reactiveRuns++;
    });
    reactiveRuns = 0;

    const states = Object.fromEntries(entries.map((e) => [e.id, true]));
    await host.reconcile(states);
    expect(reactiveRuns).toBe(1);
    expect(host.navItems.value.length).toBe(8);

    // Warm reconcile with identical states should trigger 0 reactive updates
    await host.reconcile({ ...states });
    expect(reactiveRuns).toBe(1);
  });

  it("deduplicates nav items and slots registered with the same id", async () => {
    const DummyA = { template: "<div>A</div>" };
    const DummyB = { template: "<div>B</div>" };
    const host = createAdminPluginHost([
      {
        id: "dup-test",
        load: () =>
          defineAdminPlugin({
            id: "dup-test",
            inject: ["admin"],
            apply(ctx) {
              const admin = ctx.require("admin");
              ctx.onDispose(
                admin.addNavItem({
                  id: "same-nav",
                  to: "/a",
                  label: "A",
                  icon: FileText,
                }),
              );
              ctx.onDispose(
                admin.addNavItem({
                  id: "same-nav",
                  to: "/b",
                  label: "B",
                  icon: FileText,
                }),
              );
              ctx.onDispose(
                admin.addSlot("dashboard:widgets", {
                  id: "same-slot",
                  component: DummyA,
                }),
              );
              ctx.onDispose(
                admin.addSlot("dashboard:widgets", {
                  id: "same-slot",
                  component: DummyB,
                }),
              );
            },
          }),
      },
    ]);
    await host.reconcile({ "dup-test": true });
    expect(host.navItems.value.filter((i) => i.id === "same-nav").length).toBe(1);
    expect(host.navItems.value.find((i) => i.id === "same-nav")?.to).toBe("/b");
    expect(host.getSlotItems("dashboard:widgets").filter((s) => s.id === "same-slot").length).toBe(
      1,
    );
    expect(host.getSlotItems("dashboard:widgets")[0]?.component).toBe(DummyB);
  });
});
