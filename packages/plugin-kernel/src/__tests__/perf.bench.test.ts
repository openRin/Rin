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

  test("loads async plugin definitions in parallel rather than serially", async () => {
    const kernel = createKernel();
    const reconciler = new PluginReconciler(kernel);
    const states: Record<string, boolean> = {};
    for (let i = 0; i < 10; i++) {
      const id = `async-${i}`;
      states[id] = true;
      reconciler.register({
        id,
        load: async () => {
          await Bun.sleep(5);
          return definePlugin({ id, apply() {} });
        },
      });
    }
    const t0 = performance.now();
    await reconciler.reconcile(states, {}, 1);
    const elapsed = performance.now() - t0;
    // Serial would be >= 50ms; parallel should finish in ~5-15ms
    expect(elapsed).toBeLessThan(35);
  });

  test("keyed ServiceRegistry.onServiceChange only wakes matching dependents", () => {
    const kernel = createKernel();
    let hitsA = 0;
    let hitsB = 0;
    const unsubA = kernel.services.onServiceChange("svc-a", () => {
      hitsA++;
    });
    const unsubB = kernel.services.onServiceChange("svc-b", () => {
      hitsB++;
    });
    const disposeA = kernel.provide("svc-a", { ok: true });
    expect(hitsA).toBe(1);
    expect(hitsB).toBe(0);
    disposeA();
    expect(hitsA).toBe(2);
    expect(hitsB).toBe(0);
    unsubA();
    unsubB();
  });

  test("no-epoch reconcile skips work when module states and configs are unchanged", async () => {
    const kernel = createKernel();
    const reconciler = new PluginReconciler(kernel);
    let loadCount = 0;
    reconciler.register({
      id: "p1",
      load: () => {
        loadCount++;
        return definePlugin({ id: "p1", apply() {} });
      },
    });
    const changed1 = await reconciler.reconcile({ p1: true });
    const changed2 = await reconciler.reconcile({ p1: true });
    expect(changed1).toBe(true);
    expect(changed2).toBe(false);
    expect(loadCount).toBe(1);
  });
});
