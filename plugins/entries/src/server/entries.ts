import { deleteEntryEmbeds } from "@openrin/blog-core";
import { type InferOutput, type RinD1Database, v } from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import { parseCacheEpochFromBatchResult, prepareCacheEpochBumpStatement } from "@openrin/core";
import { prepDelete, prepUpdate } from "@openrin/db";
import type { MarkdownPluginHooks } from "@openrin/markdown/edge";
import type { PluginRuntimeContext } from "@openrin/plugin-kernel/server";
import type { ServerEnv } from "@openrin/server";
import { requireAuth } from "@openrin/server/auth";
import { AppError, validateJson } from "@openrin/server/errors";
import { parseIdParam } from "@openrin/server/utils";
import { captureEntryWrites } from "../provenance.ts";
import { registerEntryCreateRoute } from "./entries-create.ts";
import { registerEntryEmbedPreviewRoute } from "./entries-embed-preview.ts";
import { registerEntryListRoutes } from "./entries-list.ts";
import {
  computeNextPinnedAt,
  loadOwnedEntry,
  runEntryWriteWithSchemaFallback,
  runWithPinnedAtFallback,
} from "./entries-shared.ts";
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
    import("./entries-batch.ts").then((m) => m.createTranslateBatchRouter(getMarkdownHooks)),
  );
  app.lazy("/batch", () => import("./entries-bulk.ts").then((m) => m.createEntryBulkRouter()));

  registerEntryEmbedPreviewRoute(app);
  registerEntryListRoutes(app);
  registerEntryCreateRoute(app, emit);
  registerEntryUpdateRoute(app, emit);

  app.patch(
    "/:id",
    validateJson(PatchEntryQuickSchema, "entries.invalidUpdatePayload"),
    async (c) => {
      const id = parseIdParam(c, "id", "entries.invalidId");
      const input = c.req.valid<InferOutput<typeof PatchEntryQuickSchema>>("json");
      if (input.pinned === undefined && input.listed === undefined) {
        throw new AppError("VALIDATION_ERROR", 400, "entries.invalidUpdatePayload");
      }

      const db = c.get("db");
      const existing = await loadOwnedEntry(db, c.get("user")!, id);
      const nextPinned = input.pinned ?? Boolean(existing.pinned);
      const nextListed = input.listed ?? Boolean(existing.listed);
      const pinnedChanged = input.pinned !== undefined && nextPinned !== Boolean(existing.pinned);
      const listedChanged = input.listed !== undefined && nextListed !== Boolean(existing.listed);
      if (!pinnedChanged && !listedChanged) {
        return c.json({
          ok: true,
          id,
          pinned: nextPinned,
          listed: nextListed,
        });
      }
      const nowIso = new Date().toISOString();
      const nextPinnedAt = pinnedChanged
        ? computeNextPinnedAt(nextPinned, existing.pinned, existing.pinned_at, nowIso)
        : undefined;
      const isPublished = existing.status === "published";
      const buildPatchFields = (includePinnedAt: boolean) => ({
        ...(pinnedChanged ? { pinned: nextPinned ? 1 : 0 } : {}),
        ...(includePinnedAt && nextPinnedAt !== undefined ? { pinned_at: nextPinnedAt } : {}),
        ...(listedChanged ? { listed: nextListed ? 1 : 0 } : {}),
        updated_at: nowIso,
      });
      const patchStmts: D1PreparedStatement[] = [
        prepUpdate(db, "entries", buildPatchFields(true), { id }),
        ...(isPublished ? [prepareCacheEpochBumpStatement(db, nowIso)] : []),
      ];
      const finishWrites = captureEntryWrites(c.get("writeProvenance"));
      const results = await runWithPinnedAtFallback(
        (includePinnedAt) => {
          if (!includePinnedAt) {
            patchStmts[0] = prepUpdate(db, "entries", buildPatchFields(false), { id });
          }
          return db.batch(patchStmts);
        },
        undefined,
        c.get("rawDb"),
      );
      const affectsListed = isPublished && (Boolean(existing.listed) || nextListed);
      finishWrites([id], isPublished ? [id] : [], affectsListed ? [id] : []);
      const cacheEpoch = isPublished
        ? parseCacheEpochFromBatchResult(results[1] as D1Result<{ value_json?: string }>)
        : undefined;

      const host = c.get("pluginHost");
      if (host) {
        await host.kernel.events.parallel("entry:after-update", {
          db: db as unknown as RinD1Database,
          entryId: id,
          slug: existing.slug,
          type: existing.type,
          status: existing.status,
          skipFtsSync: true,
        });
      }

      return c.json({
        ok: true,
        id,
        pinned: nextPinned,
        listed: nextListed,
        ...(cacheEpoch !== undefined ? { cacheEpoch } : {}),
      });
    },
  );

  app.delete("/:id", async (c) => {
    const id = parseIdParam(c, "id", "entries.invalidId");
    const db = c.get("db");
    const existing = await loadOwnedEntry(db, c.get("user")!, id);

    const isPublished = existing.status === "published";
    const finishWrites = captureEntryWrites(c.get("writeProvenance"));
    const results = await runEntryWriteWithSchemaFallback(c.get("rawDb"), () =>
      db.batch([
        prepDelete(db, "entries", { id }),
        ...(isPublished ? [prepareCacheEpochBumpStatement(db)] : []),
      ]),
    );
    const cacheEpoch = isPublished
      ? parseCacheEpochFromBatchResult(results[1] as D1Result<{ value_json?: string }>)
      : undefined;

    await deleteEntryEmbeds(c.get("rawDb"), id);
    const isListed = isPublished && Boolean(existing.listed);
    finishWrites([id], isPublished ? [id] : [], isListed ? [id] : []);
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

    return c.json({
      ok: true,
      type: existing.type,
      ...(cacheEpoch !== undefined ? { cacheEpoch } : {}),
    });
  });

  return app;
}
