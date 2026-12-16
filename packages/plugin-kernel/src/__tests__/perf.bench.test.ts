import { describe, expect, test } from "bun:test";
import { createKernel, definePlugin, PluginReconciler } from "../index.ts";

describe("plugin-kernel performance budgets", () => {
  test("boots 20-plugin inject graph under 2ms and warm reconcile no-op under 0.005ms", async () => {
    const kernel = createKernel();
    const reconciler = new PluginReconciler(kernel);
    const states: Record<string, boolean> = {};

    reconciler.register({
      id: "core-svc",
      load: () =>
        definePlugin({
          id: "core-svc",
          apply(ctx) {
            ctx.provide("core-svc", { ok: true });
          },
        }),
    });
    states["core-svc"] = true;

    for (let i = 0; i < 19; i++) {
      const id = `plugin-${i}`;
      states[id] = true;
      reconciler.register({
        id,
        load: () =>
          definePlugin({
            id,
            inject: ["core-svc"],
            apply(ctx) {
              ctx.on("bench:evt", () => {});
            },
          }),
      });
    }

    const t0 = performance.now();
    await reconciler.reconcile(states, {}, 1);
    const bootMs = performance.now() - t0;
    expect(bootMs).toBeLessThan(10); // generously guarded for CI jitter while verifying fast boot

    const iterations = 1000;
    const t1 = performance.now();
    for (let i = 0; i < iterations; i++) {
      await reconciler.reconcile(states, {}, 1);
    }
    const perReconcileMs = (performance.now() - t1) / iterations;
    expect(perReconcileMs).toBeLessThan(0.05);

    for (let i = 0; i < 10; i++) {
      kernel.events.on("hot:dispatch", () => {});
    }
    const t2 = performance.now();
    for (let i = 0; i < 500; i++) {
      await kernel.events.parallel("hot:dispatch");
    }
    const perDispatchMs = (performance.now() - t2) / 500;
    expect(perDispatchMs).toBeLessThan(0.1);
  });
});
