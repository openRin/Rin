import { Router } from "@openrin/contracts/router";
import {
  createKernel,
  type Kernel,
  PluginReconciler,
  type ReconcilePluginEntry,
} from "@openrin/plugin-kernel";
import { EdgeAssetsDriver } from "./drivers/assets-driver.ts";
import { EdgeBlobDriver } from "./drivers/blob-driver.ts";
import { EdgeD1Driver } from "./drivers/d1-driver.ts";
import { EdgeTasksDriver, type TaskEnvelope } from "./drivers/tasks-driver.ts";
import type {
  EdgeEnvBindings,
  EdgeExecutionContext,
  EdgeMessageBatch,
  EdgeScheduledController,
} from "./drivers/types.ts";
import { LiveEngineService, type LiveHtmlSanitizer } from "./live-engine.ts";
import { ResourceRuntimeService } from "./resource-runtime.ts";
import { type StaticCacheAdapter, StaticEngineService } from "./static-engine.ts";

export interface EdgeAppOptions {
  readonly plugins: readonly ReconcilePluginEntry[];
  readonly initialStates?: Record<string, boolean>;
  readonly sanitizeHtml?: LiveHtmlSanitizer;
  readonly cache?: StaticCacheAdapter | null;
}

export interface EdgeWorkerApp<TEnv extends EdgeEnvBindings = EdgeEnvBindings> {
  readonly kernel: Kernel;
  readonly reconciler: PluginReconciler;
  readonly router: Router<{ Bindings: TEnv; Variables: Record<string, unknown> }>;
  readonly tasks: EdgeTasksDriver;
  readonly live: LiveEngineService;
  readonly resources: ResourceRuntimeService;
  getStatic(env: TEnv): StaticEngineService;
  reconcile(env: TEnv, states?: Record<string, boolean>, epoch?: number): Promise<void>;
  fetch(req: Request, env: TEnv, execCtx?: EdgeExecutionContext): Promise<Response>;
  scheduled(
    controller: EdgeScheduledController,
    env: TEnv,
    execCtx?: EdgeExecutionContext,
  ): Promise<void>;
  queue(
    batch: EdgeMessageBatch<TaskEnvelope>,
    env: TEnv,
    execCtx?: EdgeExecutionContext,
  ): Promise<void>;
}

export function createEdgeApp<TEnv extends EdgeEnvBindings = EdgeEnvBindings>(
  options: EdgeAppOptions,
): EdgeWorkerApp<TEnv> {
  const kernel = createKernel();
  const reconciler = new PluginReconciler(kernel);
  reconciler.registerAll(options.plugins);

  const router = new Router<{ Bindings: TEnv; Variables: Record<string, unknown> }>();
  const tasks = new EdgeTasksDriver();
  const live = new LiveEngineService(
    options.sanitizeHtml ? { sanitizeHtml: options.sanitizeHtml } : undefined,
  );
  const resources = new ResourceRuntimeService();

  let activeD1: EdgeD1Driver | null = null;
  let lastStaticD1: EdgeD1Driver | null = null;
  let activeBlob: EdgeBlobDriver | null = null;
  let activeAssets: EdgeAssetsDriver | null = null;
  let activeStatic = new StaticEngineService({
    cache: options.cache,
  });

  function syncBindings(env: TEnv): StaticEngineService {
    const nextD1 = env.DB ? new EdgeD1Driver(env.DB) : null;
    const nextBlob = EdgeBlobDriver.fromEnv(env);
    const nextAssets = new EdgeAssetsDriver(env.ASSETS);

    if (!activeD1 && nextD1) activeD1 = nextD1;
    if (!activeBlob || nextBlob.available !== activeBlob.available) activeBlob = nextBlob;
    activeAssets = nextAssets;

    if (nextD1) {
      kernel.provide("db", nextD1);
    }
    kernel.provide("blob", activeBlob);
    kernel.provide("assets", activeAssets);

    if (nextD1 && lastStaticD1 !== nextD1) {
      lastStaticD1 = nextD1;
      activeStatic = new StaticEngineService({
        db: nextD1,
        blob: activeBlob,
        cache: options.cache,
      });
      kernel.provide("static", activeStatic);
    }
    return activeStatic;
  }

  kernel.provide("tasks", tasks);
  kernel.provide("live", live);
  kernel.provide("resources", resources);
  kernel.provide("router", router);
  kernel.provide("static", activeStatic);

  const defaultStates: Record<string, boolean> = { ...(options.initialStates ?? {}) };
  for (const p of options.plugins) {
    if (!(p.id in defaultStates)) defaultStates[p.id] = true;
  }

  async function reconcile(
    env: TEnv,
    states: Record<string, boolean> = defaultStates,
    epoch?: number,
  ): Promise<void> {
    syncBindings(env);
    await reconciler.reconcile(states, undefined, epoch);
  }

  return {
    kernel,
    reconciler,
    router,
    tasks,
    live,
    resources,
    getStatic(env: TEnv) {
      return syncBindings(env);
    },
    reconcile,
    async fetch(req: Request, env: TEnv, execCtx?: EdgeExecutionContext): Promise<Response> {
      const staticEngine = syncBindings(env);
      await reconciler.reconcile(defaultStates);

      const liveRes = await live.handleRequest(req);
      if (liveRes) return liveRes;

      const staticRes = await staticEngine.handleRequest(req, execCtx);
      if (staticRes) return staticRes;

      const apiRes = await router.fetch(req, env, execCtx as never);
      if (apiRes.status !== 404) return apiRes;

      if (activeAssets?.available) {
        const assetRes = await activeAssets.serveAsset(req);
        if (assetRes.status !== 404) return assetRes;
      }
      return apiRes;
    },
    async scheduled(controller: EdgeScheduledController, env: TEnv): Promise<void> {
      const staticEngine = syncBindings(env);
      await reconciler.reconcile(defaultStates);
      await staticEngine.drainRevalidations(25, "https://localhost");
      await tasks.handleScheduled(controller);
    },
    async queue(batch: EdgeMessageBatch<TaskEnvelope>, env: TEnv): Promise<void> {
      syncBindings(env);
      await reconciler.reconcile(defaultStates);
      await tasks.handleQueueBatch(batch);
    },
  };
}

export function createEdgeWorker<TEnv extends EdgeEnvBindings = EdgeEnvBindings>(
  app: EdgeWorkerApp<TEnv>,
) {
  return {
    fetch: (req: Request, env: TEnv, ctx?: EdgeExecutionContext) => app.fetch(req, env, ctx),
    scheduled: (ctrl: EdgeScheduledController, env: TEnv, ctx?: EdgeExecutionContext) =>
      app.scheduled(ctrl, env, ctx),
    queue: (batch: EdgeMessageBatch<TaskEnvelope>, env: TEnv, ctx?: EdgeExecutionContext) =>
      app.queue(batch, env, ctx),
  };
}
