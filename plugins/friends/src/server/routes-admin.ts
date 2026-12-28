import { captureWrites } from "@openrin/blog-core";
import * as contracts from "@openrin/blog-core/contracts";
import { type InferOutput, type Schema, v } from "@openrin/contracts";
import { Router, type RouterContext } from "@openrin/contracts/router";
import * as core from "@openrin/core";
import * as d1 from "@openrin/db";
import type { PluginRuntimeContext } from "@openrin/plugin-kernel/server";
import type { ServerEnv } from "@openrin/server";
import { requirePermission } from "@openrin/server/auth";
import { resolveTaskQueue } from "@openrin/server/bindings";
import { AppError, validateJson, validationErrorResponse } from "@openrin/server/errors";
import { enqueueTaskBatch } from "@openrin/server/task-queue";
import { parseIdParam, parseOptionalPagination } from "@openrin/server/utils";
import { RecompressFriendAvatarsSchema } from "../lib/avatar-compress-contracts.ts";
import * as media from "./friends-avatar-ops.ts";
import * as avatars from "./friends-avatars.ts";
import { checkAllFriendsHealth, checkFriendsHealthBatch } from "./friends-health.ts";
import { recompressFriendAvatarsByIds } from "./friends-recompress.ts";
import * as order from "./friends-reorder.ts";
import { toFriendDto, validateAvatarUrl, validateHttpUrl } from "./routes-public.ts";

type Friend = d1.TableRow<"friends">;
type Context = RouterContext<ServerEnv>;

function friendFields(input: contracts.UpdateFriendInput, mode: "create" | "patch") {
  const { siteUrl, avatarUrl } = input;
  const site = () => (siteUrl === undefined ? undefined : validateHttpUrl(siteUrl));
  const avatar = () => (avatarUrl === undefined ? undefined : validateAvatarUrl(avatarUrl));
  // Preserve the first validation error when both URLs are invalid.
  const urls =
    mode === "create"
      ? { site_url: site(), avatar_url: avatar() }
      : { avatar_url: avatar(), site_url: site() };
  const rss = input.rssUrl?.trim();
  return {
    name: input.name,
    description: input.description,
    ...urls,
    rss_url: input.rssUrl === undefined ? undefined : rss ? validateHttpUrl(rss) : null,
    status: input.status,
    sort_order: input.sortOrder,
    updated_at: new Date().toISOString(),
  };
}

async function hasAvatarAsset(db: D1Database, url: string) {
  if (media.isLocalAvatarCandidate(url)) return true;
  try {
    const query = d1.sql`SELECT 1 AS hit FROM media_assets WHERE url = ${url} LIMIT 1`;
    const row = await d1.queryOne<{ hit: number }>(db, query);
    return Boolean(row?.hit);
  } catch (err) {
    if (!core.isMissingTableError(err)) throw err;
    return false;
  }
}

async function bumpEpoch(db: D1Database, now: string, changed: boolean) {
  if (!changed) return 0;
  const result = await core.prepareCacheEpochBumpStatement(db, now).run();
  return core.parseCacheEpochFromBatchResult(result);
}

async function saveFriend(db: D1Database, stmt: D1PreparedStatement, now: string, bump: boolean) {
  const statements = [stmt];
  if (bump) statements.push(core.prepareCacheEpochBumpStatement(db, now));
  const [result, epoch] = await db.batch(statements);
  const row = result?.results?.[0] as Friend | undefined;
  const cacheEpoch = bump ? core.parseCacheEpochFromBatchResult(epoch) : 0;
  return { row, cacheEpoch };
}

function avatarContext(c: Context) {
  return { selfOrigin: new URL(c.req.url).origin, uploaderId: c.get("user")?.id ?? null };
}

export function createAdminFriendsRoutes(emit?: PluginRuntimeContext["emit"]) {
  const app = new Router<ServerEnv>();
  app.use("*", requirePermission("friends:manage"));
  const syncAvatar = (c: Context, row: Friend) =>
    media.syncFriendAvatarRef(c.get("rawDb"), emit, row.id, row.name, row.avatar_url);

  app.get("/", async (c) => {
    const db = c.get("db");
    const status = c.req.query("status");
    const args = contracts.FRIEND_STATUSES.filter((value) => value === status);
    const from = args.length ? "FROM friends WHERE status = ?" : "FROM friends";
    const page = parseOptionalPagination(c, { defaultLimit: 20, maxLimit: 100 });
    const limit = page ? d1.sql` LIMIT ${page.limit} OFFSET ${page.offset}` : d1.sql``;
    const list = async (orderBy: string) =>
      db.batch([
        db.prepare(`SELECT COUNT(*) AS total ${from}`).bind(...args),
        db
          .prepare(`SELECT * ${from} ORDER BY ${orderBy}${limit.text}`)
          .bind(...args, ...limit.params),
      ]);
    const [count, rows] = await list(order.FRIENDS_ORDER_BY).catch((err) => {
      if (!order.isMissingRankKeyError(err)) throw err;
      return list(order.FRIENDS_LEGACY_ORDER_BY);
    });
    const total = Number((count?.results?.[0] as { total?: number } | undefined)?.total ?? 0);
    return c.json({ items: ((rows?.results ?? []) as Friend[]).map(toFriendDto), total });
  });

  function friendWrites(c: Context) {
    const tracker = c.get("writeProvenance");
    const refine = captureWrites(tracker);
    return (ids: number[], visible: number[]) => {
      const hidden = new Set(ids.map((id) => `friend:${id}`));
      for (const id of visible) {
        hidden.delete(`friend:${id}`);
        tracker?.mutatedTags.add(`friend:${id}`);
        tracker?.mutatedTags.add("friends:list");
      }
      refine((tag) => hidden.has(tag) || (!visible.length && tag === "friends:list"));
    };
  }

  const create = contracts.AdminFriendSchema;
  app.post("/", validateJson(create, "friends.invalidPayload"), async (c) => {
    const db = c.get("db");
    const fields = friendFields(c.req.valid<InferOutput<typeof create>>("json"), "create");
    const values = {
      ...fields,
      rank_key: (await order.resolveNextAppendRankKey(db)) ?? undefined,
      health_status: "unknown",
      created_at: fields.updated_at,
    };
    const insert = d1.prepInsert(db, "friends", values, { returning: true });
    const visible = fields.status === "approved";
    const refine = friendWrites(c);
    const { row, cacheEpoch } = await saveFriend(db, insert, fields.updated_at, visible);
    if (!row) throw new Error("Friend insert returned no row");
    refine([row.id], visible ? [row.id] : []);
    if (await hasAvatarAsset(db, row.avatar_url)) await syncAvatar(c, row);
    return c.json({ friend: toFriendDto(row), cacheEpoch }, 201);
  });

  const checkHealthBatchSchema = v.object({
    afterId: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0))),
    limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(200))),
  });
  app.post("/check-health", async (c) => {
    const selfHost = new URL(c.req.url).hostname;
    const rawBody = await c.req.text();
    if (rawBody.trim().length > 0) {
      let jsonBody: unknown;
      try {
        jsonBody = JSON.parse(rawBody);
      } catch {
        throw new AppError("VALIDATION_ERROR", 400, "friends.invalidPayload");
      }
      const parsed = v.safeParse(checkHealthBatchSchema, jsonBody);
      if (!parsed.success) {
        return validationErrorResponse(c, "friends.invalidPayload", parsed.issues);
      }
      if (parsed.output.afterId !== undefined) {
        const batch = await checkFriendsHealthBatch(c.get("db"), {
          selfHost,
          afterId: parsed.output.afterId,
          ...(parsed.output.limit !== undefined ? { limit: parsed.output.limit } : {}),
        });
        return c.json(batch);
      }
      const results = await checkAllFriendsHealth(c.get("db"), {
        selfHost,
        force: true,
        ...(parsed.output.limit !== undefined ? { limit: parsed.output.limit } : {}),
      });
      return c.json({ checked: results.length, results });
    }
    const results = await checkAllFriendsHealth(c.get("db"), { selfHost, force: true });
    return c.json({ checked: results.length, results });
  });

  const reorder = contracts.ReorderFriendSchema;
  app.post("/reorder", validateJson(reorder, "friends.invalidPayload"), async (c) => {
    const input = c.req.valid<InferOutput<typeof reorder>>("json");
    return c.json(await order.reorderFriend(c.get("db"), input));
  });

  function batchPost<Input, Output>(
    path: string,
    schema: Schema<Input, Output>,
    handle: (c: Context, input: Output) => Promise<Response>,
  ) {
    app.post(path, validateJson(schema, "friends.invalidBatchPayload"), (c) =>
      handle(c, c.req.valid<Output>("json")),
    );
  }

  batchPost("/batch", contracts.BatchFriendsSchema, async (c, { ids, action }) => {
    const db = c.get("rawDb");
    const chunks = d1.chunkArray([...new Set(ids)], 80);
    const now = new Date().toISOString();
    const status = action === "approve" ? "approved" : "rejected";
    const groups = chunks.map((chunk) => d1.sql`WHERE id IN ${d1.sql.in(chunk)}`);
    const reads =
      action === "approve"
        ? []
        : groups.map((where) =>
            d1.prepSql(db, d1.sql`SELECT id FROM friends ${where} AND status = 'approved'`),
          );
    const writes = groups.map((where) => {
      if (action === "delete") {
        return d1.prepSql(db, d1.sql`DELETE FROM friends ${where} RETURNING id`);
      }
      return d1.prepSql(
        db,
        d1.sql`UPDATE friends SET status = ${status}, updated_at = ${now}
               ${where} AND status != ${status} RETURNING id`,
      );
    });
    const refine = friendWrites(c);
    const results = writes.length ? await db.batch([...reads, ...writes]) : [];
    const approved = new Set(d1.collectReturningIds(results, 0, reads.length));
    const affectedIds = d1.collectReturningIds(results, reads.length, writes.length);
    refine(
      affectedIds,
      affectedIds.filter((id) => action === "approve" || approved.has(id)),
    );
    const affectedCount = affectedIds.length;
    if (action === "delete" && affectedCount > 0) {
      await media.deleteFriendMediaRefsBatch(db, affectedIds);
    }
    const changed = affectedIds.some((id) => action === "approve" || approved.has(id));
    const cacheEpoch = await bumpEpoch(db, now, changed);
    const response = { ok: true, action, affectedCount, affectedIds, cacheEpoch };
    return c.json(response satisfies contracts.BatchFriendsResponse);
  });

  batchPost("/localize-avatars", contracts.LocalizeFriendAvatarsSchema, async (c, input) => {
    const ids = [...new Set(input.ids)];
    if (ids.length <= avatars.LOCALIZE_AVATARS_QUEUE_THRESHOLD || !resolveTaskQueue(c.env)) {
      return c.json(await avatars.localizeFriendAvatars(c, ids, { emit }));
    }
    const context = avatarContext(c);
    const tasks = d1.chunkArray(ids, avatars.LOCALIZE_AVATARS_QUEUE_CHUNK).map((chunk) => ({
      type: avatars.LOCALIZE_AVATARS_QUEUE_TASK,
      data: { ids: chunk, ...context },
    }));
    await enqueueTaskBatch(c.env, tasks);
    const response: contracts.LocalizeFriendAvatarsResponse = {
      ok: true,
      mode: "queue",
      queuedCount: ids.length,
      localizedCount: 0,
      skippedCount: 0,
      failedCount: 0,
      results: [],
      cacheEpoch: 0,
    };
    return c.json(response, 202);
  });

  batchPost("/recompress-avatars", RecompressFriendAvatarsSchema, async (c, { ids, force }) => {
    const result = await recompressFriendAvatarsByIds(
      { db: c.get("db"), rawDb: c.get("rawDb"), env: c.env, ...avatarContext(c), context: c },
      { ids, force, allowQueue: true, emit },
    );
    return c.json(result, result.mode === "queue" ? 202 : 200);
  });

  const update = contracts.UpdateFriendSchema;
  app.patch("/:id", validateJson(update, "friends.invalidUpdatePayload"), async (c) => {
    const id = parseIdParam(c, "id", "friends.invalidId");
    const db = c.get("db");
    const input = c.req.valid<InferOutput<typeof update>>("json");
    const query = d1.sql`SELECT status FROM friends WHERE id = ${id} LIMIT 1`;
    const existing = await d1.queryOne<{ status: string }>(db, query);
    if (!existing) throw new AppError("NOT_FOUND", 404, "friends.notFound");
    const affectsPublic = existing.status === "approved" || input.status === "approved";
    const fields = friendFields(input, "patch");
    const patch = d1.prepUpdate(db, "friends", fields, { id }, { returning: true });
    const refine = friendWrites(c);
    const { row, cacheEpoch } = await saveFriend(db, patch, fields.updated_at, affectsPublic);
    if (!row) throw new AppError("NOT_FOUND", 404, "friends.notFound");
    refine([id], affectsPublic ? [id] : []);
    if (input.avatarUrl !== undefined || input.name !== undefined) await syncAvatar(c, row);
    return c.json({ friend: toFriendDto(row), cacheEpoch });
  });

  app.delete("/:id", async (c) => {
    const id = parseIdParam(c, "id", "friends.invalidId");
    const db = c.get("db");
    const now = new Date().toISOString();
    const refine = friendWrites(c);
    const deleted = await d1.deleteRow(db, "friends", { id });
    if (!deleted) throw new AppError("NOT_FOUND", 404, "friends.notFound");
    refine([id], deleted.status === "approved" ? [id] : []);
    const cacheEpoch = await bumpEpoch(db, now, deleted.status === "approved");
    await media.deleteFriendMediaRefsBatch(c.get("rawDb"), [id]);
    return c.json({ ok: true, cacheEpoch });
  });

  return app;
}
