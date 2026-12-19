import { canManageEntry } from "@openrin/blog-core";
import { isMissingPinnedAtColumnError } from "@openrin/blog-core/fast-reader";
import { type InferOutput, type RinD1Database, v } from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import { parseCacheEpochFromBatchResult, prepareCacheEpochBumpStatement } from "@openrin/core";
import { findOne, prepDelete, prepUpdate } from "@openrin/db";
import type { MarkdownPluginHooks } from "@openrin/markdown/edge";
import type { PluginRuntimeContext } from "@openrin/plugin-kernel/server";
import type { ServerEnv } from "@openrin/server";
import { requireAuth } from "@openrin/server/auth";
import { resourceCacheScope, setCacheScope } from "@openrin/server/cache-scope";
import { AppError, resolveRequestLocaleFromContext, validateJson } from "@openrin/server/errors";
import { enqueueTask } from "@openrin/server/task-queue";
import { parseIdParam } from "@openrin/server/utils";
import { registerEntryCreateRoute } from "./entries-create.ts";
import { registerEntryListRoutes } from "./entries-list.ts";
import { registerEntryUpdateRoute } from "./entries-update.ts";

const PatchEntryQuickSchema = v.object({
  pinned: v.optional(v.boolean()),
  listed: v.optional(v.boolean()),
});

type KernelEmit = PluginRuntimeContext["emit"];

export function createEntryRoutes(
  emit?: KernelEmit,
  getMarkdownHooks?: () => MarkdownPluginHooks | undefined,
) {
  const app = new Router<ServerEnv>();
  app.use("*", requireAuth);

  app.lazy("/stale-renders", () =>
    import("./entries-batch.ts").then((m) => m.createStaleRendersRouter(getMarkdownHooks)),
  );
  app.lazy("/translate-batch", () =>
    import("./entries-batch.ts").then((m) => m.createTranslateBatchRouter()),
  );
  app.lazy("/batch", () => import("./entries-bulk.ts").then((m) => m.createEntryBulkRouter()));

  registerEntryListRoutes(app);

  registerEntryCreateRoute(app, emit);
  registerEntryUpdateRoute(app, emit);

  app.patch(
    "/:id",
    validateJson(PatchEntryQuickSchema, "entries.invalidUpdatePayload"),
    async (c) => {
      const user = c.get("user")!;
      const id = parseIdParam(c, "id", "entries.invalidId");
      const input = c.req.valid<InferOutput<typeof PatchEntryQuickSchema>>("json");
      if (input.pinned === undefined && input.listed === undefined) {
        throw new AppError("VALIDATION_ERROR", 400, "entries.invalidUpdatePayload");
      }

      const db = c.get("db");
      const existing = await findOne(db, "entries", { id });
      if (!existing) {
        throw new AppError("NOT_FOUND", 404, "entries.notFound");
      }
      if (!canManageEntry(user, existing.author_id)) {
        throw new AppError("FORBIDDEN", 403, "entries.notOwner");
      }

      const nextPinned = input.pinned ?? Boolean(existing.pinned);
      const nextListed = input.listed ?? Boolean(existing.listed);
      const nowIso = new Date().toISOString();
      const nextPinnedAt =
        input.pinned !== undefined
          ? nextPinned
            ? existing.pinned
              ? (existing.pinned_at ?? nowIso)
              : nowIso
            : null
          : undefined;
      const buildBatch = (includePinnedAt: boolean) => [
        prepUpdate(
          db,
          "entries",
          {
            pinned: nextPinned ? 1 : 0,
            ...(includePinnedAt && nextPinnedAt !== undefined ? { pinned_at: nextPinnedAt } : {}),
            listed: nextListed ? 1 : 0,
            updated_at: nowIso,
          },
          { id },
        ),
        prepareCacheEpochBumpStatement(db, nowIso),
      ];
      let results: D1Result<unknown>[];
      try {
        results = await db.batch(buildBatch(true));
      } catch (err) {
        if (!isMissingPinnedAtColumnError(err)) throw err;
        results = await db.batch(buildBatch(false));
      }
      const cacheEpoch = parseCacheEpochFromBatchResult(
        results[1] as D1Result<{ value_json?: string }>,
      );

      const host = c.get("pluginHost");
      if (host) {
        await host.kernel.events.parallel("entry:after-update", {
          db: db as unknown as RinD1Database,
          entryId: id,
          slug: existing.slug,
          type: existing.type,
          status: existing.status,
        });
      }

      setCacheScope(c, existing.status === "published" ? resourceCacheScope("entry", id) : "none");
      return c.json({ ok: true, id, pinned: nextPinned, listed: nextListed, cacheEpoch });
    },
  );

  app.delete("/:id", async (c) => {
    const user = c.get("user")!;
    const id = parseIdParam(c, "id", "entries.invalidId");

    const db = c.get("db");
    const existing = await findOne(db, "entries", { id });
    if (!existing) {
      throw new AppError("NOT_FOUND", 404, "entries.notFound");
    }
    if (!canManageEntry(user, existing.author_id)) {
      throw new AppError("FORBIDDEN", 403, "entries.notOwner");
    }

    const results = await db.batch([
      prepDelete(db, "entries", { id }),
      prepareCacheEpochBumpStatement(db),
    ]);
    const cacheEpoch = parseCacheEpochFromBatchResult(
      results[1] as D1Result<{ value_json?: string }>,
    );

    await emit?.parallel(
      "media:sync-references" as never,
      {
        db: c.get("rawDb"),
        refKind: "entry",
        refId: id,
        refLabel: "",
        texts: [],
      } as never,
    );

    const host = c.get("pluginHost");
    if (host) {
      await host.kernel.events.parallel("entry:after-delete", {
        db: db as unknown as RinD1Database,
        entryId: id,
      });
    }

    setCacheScope(c, existing.status === "published" ? resourceCacheScope("entry", id) : "none");
    return c.json({ ok: true, type: existing.type, cacheEpoch });
  });

  app.post("/:id/ai-summary", async (c) => {
    const host = c.get("pluginHost");
    if (host && !(await host.isPluginEnabled("ai-summary", c.env, c.get("db")))) {
      throw new AppError("MODULE_DISABLED", 403, "common.moduleDisabled", {
        params: { featureId: "ai-summary" },
      });
    }
    const user = c.get("user")!;
    const id = parseIdParam(c, "id", "entries.invalidId");

    const db = c.get("db");
    const existing = await findOne(db, "entries", { id });
    if (!existing) {
      throw new AppError("NOT_FOUND", 404, "entries.notFound");
    }
    if (!canManageEntry(user, existing.author_id)) {
      throw new AppError("FORBIDDEN", 403, "entries.notOwner");
    }

    let locale: string | undefined;
    let override: { title?: string; contentMd?: string } | undefined;
    try {
      const body = (await c.req.json()) as {
        locale?: string;
        title?: string;
        contentMd?: string;
      };
      if (typeof body?.locale === "string" && body.locale.trim()) {
        locale = body.locale.trim();
      }
      if (typeof body?.title === "string" || typeof body?.contentMd === "string") {
        override = {
          title: typeof body.title === "string" ? body.title : undefined,
          contentMd: typeof body.contentMd === "string" ? body.contentMd : undefined,
        };
      }
    } catch {
      // Optional body
    }

    if (!override) {
      await enqueueTask(c.env, { type: "ai-summary", data: { entryId: id, locale } });
      setCacheScope(c, "none");
      return c.json({ ok: true, queued: true });
    }

    const res = (await emit?.bail(
      "ai-summary:generate" as never,
      {
        db,
        entryId: id,
        locale,
        override,
        requestLocale: resolveRequestLocaleFromContext(c),
        env: c.env,
      } as never,
    )) as { ok: boolean; aiSummary?: string; reason?: string } | undefined;
    if (!res) {
      throw new AppError("MODULE_DISABLED", 403, "common.moduleDisabled", {
        params: { featureId: "ai-summary" },
      });
    }

    setCacheScope(c, "none");
    return c.json({
      ok: res.ok,
      queued: false,
      aiSummary: res.aiSummary,
      reason: res.reason,
    });
  });

  return app;
}
