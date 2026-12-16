import { describe, expect, test } from "bun:test";
import { createKernel, definePlugin, PluginReconciler } from "../index.ts";

describe("plugin-kernel core", () => {
  test("executes LIFO disposal and cascades to inject dependents", async () => {
    const kernel = createKernel();
    const trace: string[] = [];

    const provider = definePlugin({
      id: "mcp",
      apply(ctx) {
        trace.push("mcp:apply");
        ctx.onDispose(() => {
          trace.push("mcp:dispose");
        });
        ctx.provide("test:mcp", { ok: true });
      },
    });

    const consumer = definePlugin({
      id: "comments",
      apply(ctx) {
        trace.push("comments:apply");
        ctx.onDispose(() => {
          trace.push("comments:dispose");
        });
        ctx.inject(["test:mcp"], () => {
          trace.push("comments+mcp:apply");
          return;
        });
      },
    });

    // Mount consumer BEFORE provider to verify reactive activation regardless of order
    const consumerHandle = kernel.plugin(consumer);
    await kernel.flush();
    expect(consumerHandle.state).toBe("active");
    expect(trace).toEqual(["comments:apply"]);

    const providerHandle = kernel.plugin(provider);
    await kernel.flush();
    expect(providerHandle.state).toBe("active");
    expect(trace).toEqual(["comments:apply", "mcp:apply", "comments+mcp:apply"]);

    // Disposing provider must unwind consumer's child inject fiber, while keeping comments active
    await providerHandle.dispose();
    await kernel.flush();
    expect(consumerHandle.state).toBe("active");
    expect(trace).toEqual(["comments:apply", "mcp:apply", "comments+mcp:apply", "mcp:dispose"]);

    await kernel.disposeAll();
    expect(trace).toEqual([
      "comments:apply",
      "mcp:apply",
      "comments+mcp:apply",
      "mcp:dispose",
      "comments:dispose",
    ]);
  });

  test("rolls back partial side effects when apply() throws", async () => {
    const kernel = createKernel({ onError: () => {} });
    const cleaned: string[] = [];

    const broken = definePlugin({
      id: "broken",
      apply(ctx) {
        ctx.onDispose(() => {
          cleaned.push("first");
        });
        ctx.onDispose(() => {
          cleaned.push("second");
        });
        throw new Error("boom");
      },
    });

    const handle = kernel.plugin(broken);
    await kernel.flush();
    expect(handle.state).toBe("failed");
    expect(handle.error?.message).toBe("boom");
    expect(cleaned).toEqual(["second", "first"]);
  });

  test("re-binds dependents when a service provider is replaced", async () => {
    const kernel = createKernel();
    const seen: string[] = [];

    const v1 = definePlugin({
      id: "ai-v1",
      apply(ctx) {
        ctx.provide("test:ai", { name: "v1" });
      },
    });
    const v2 = definePlugin({
      id: "ai-v2",
      apply(ctx) {
        ctx.provide("test:ai", { name: "v2" });
      },
    });
    const consumer = definePlugin({
      id: "summarizer",
      inject: ["test:ai"],
      apply(ctx) {
        const ai = ctx.require("test:ai") as { name: string };
        seen.push(`start:${ai.name}`);
        ctx.onDispose(() => {
          seen.push(`stop:${ai.name}`);
        });
      },
    });

    await kernel.mount("ai-v1", v1);
    await kernel.mount("summarizer", consumer);
    await kernel.flush();
    expect(seen).toEqual(["start:v1"]);

    await kernel.mount("ai-v2", v2);
    await kernel.flush();
    expect(seen).toEqual(["start:v1", "stop:v1", "start:v2"]);
  });

  test("EventBus supports parallel, serial, bail, waterfall, and priority ordering", async () => {
    const kernel = createKernel();
    const order: string[] = [];

    kernel.events.on(
      "seq",
      () => {
        order.push("p10");
      },
      { priority: 10 },
    );
    kernel.events.on(
      "seq",
      () => {
        order.push("p-5");
      },
      { priority: -5 },
    );
    await kernel.events.serial("seq");
    expect(order).toEqual(["p-5", "p10"]);

    kernel.events.on("bail-test", () => undefined, { priority: 1 });
    kernel.events.on("bail-test", () => "stopped", { priority: 2 });
    kernel.events.on("bail-test", () => "never", { priority: 3 });
    expect(await kernel.events.bail("bail-test")).toBe("stopped");

    kernel.events.on("pipe", (v: unknown) => `${String(v)}+A`, { priority: 1 });
    kernel.events.on("pipe", (v: unknown) => `${String(v)}+B`, { priority: 2 });
    expect(await kernel.events.waterfall("pipe", "init")).toBe("init+A+B");
  });

  test("PluginReconciler skips unchanged epochs and only updates changed plugins", async () => {
    const kernel = createKernel();
    const reconciler = new PluginReconciler(kernel);
    let mountA = 0;
    let mountB = 0;

    reconciler.register({
      id: "a",
      load: () =>
        definePlugin({
          id: "a",
          apply() {
            mountA++;
          },
        }),
    });
    reconciler.register({
      id: "b",
      load: () =>
        definePlugin({
          id: "b",
          apply() {
            mountB++;
          },
        }),
    });

    const didRun1 = await reconciler.reconcile({ a: true, b: true }, { a: { x: 1 } }, 1);
    expect(didRun1).toBe(true);
    expect(mountA).toBe(1);
    expect(mountB).toBe(1);

    // Same epoch -> O(1) no-op
    const didRun2 = await reconciler.reconcile({ a: true, b: true }, { a: { x: 1 } }, 1);
    expect(didRun2).toBe(false);
    expect(mountA).toBe(1);
    expect(mountB).toBe(1);

    // Change config of A only -> B must not remount
    await reconciler.reconcile({ a: true, b: true }, { a: { x: 2 } }, 2);
    expect(mountA).toBe(2);
    expect(mountB).toBe(1);

    // Disable A -> B stays mounted
    await reconciler.reconcile({ a: false, b: true }, { a: { x: 2 } }, 3);
    expect(kernel.getFiber("a")).toBeUndefined();
    expect(kernel.getFiber("b")?.state).toBe("active");
  });
});
