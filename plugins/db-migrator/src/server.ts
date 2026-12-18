import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import type { RinEnv } from "@openrin/server";
import { handleCopyChunkTask, handlePrepareTask, handleVerifyTask } from "./server/engine.ts";
import { TASK_COPY_CHUNK, TASK_PREPARE, TASK_VERIFY } from "./server/types.ts";

export const dbMigratorServerPlugin = defineServerPlugin({
  id: "db-migrator",
  name: "Database Migrator",
  description: "Migrate schema and data between two bound D1 databases via Cloudflare Queue",
  defaultEnabled: true,
  inject: { required: ["router"], optional: ["queue"] },
  apply(ctx) {
    const router = ctx.require("router");
    ctx.onDispose(
      router.lazy("/v1/admin/db-migrator", () =>
        import("./server/routes.ts").then((m) => m.createDbMigratorRoutes()),
      ),
    );

    ctx.inject(["queue"], (qPluginCtx) => {
      const queue = qPluginCtx.require("queue");
      qPluginCtx.onDispose(
        queue.register(TASK_PREPARE, async (data, qCtx) => {
          await handlePrepareTask(qCtx.env as unknown as RinEnv, data, qCtx.isFinalAttempt);
        }),
      );
      qPluginCtx.onDispose(
        queue.register(TASK_COPY_CHUNK, async (data, qCtx) => {
          await handleCopyChunkTask(qCtx.env as unknown as RinEnv, data, qCtx.isFinalAttempt);
        }),
      );
      qPluginCtx.onDispose(
        queue.register(TASK_VERIFY, async (data, qCtx) => {
          await handleVerifyTask(qCtx.env as unknown as RinEnv, data, qCtx.isFinalAttempt);
        }),
      );
    });
  },
});

export default dbMigratorServerPlugin;
