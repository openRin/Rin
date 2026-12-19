import {
  AdminFriendSchema,
  type BatchFriendsResponse,
  BatchFriendsSchema,
  FRIEND_STATUSES,
  type FriendStatus,
  type LocalizeFriendAvatarsResponse,
  LocalizeFriendAvatarsSchema,
  ReorderFriendSchema,
  UpdateFriendSchema,
} from "@openrin/blog-core/contracts";
import type { InferOutput } from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import { parseCacheEpochFromBatchResult, prepareCacheEpochBumpStatement } from "@openrin/core";
import { chunkArray, prepDelete, prepInsert, prepUpdate, type TableRow } from "@openrin/db";
import type { PluginRuntimeContext } from "@openrin/plugin-kernel/server";
import type { ServerEnv } from "@openrin/server";
import { requirePermission } from "@openrin/server/auth";
import { resolveTaskQueue } from "@openrin/server/bindings";
import { cacheScopeMiddleware, setCacheScope } from "@openrin/server/cache-scope";
import { AppError, validateJson } from "@openrin/server/errors";
import { enqueueTaskBatch } from "@openrin/server/task-queue";
import { parseIdParam, parseOptionalPagination } from "@openrin/server/utils";
import { RecompressFriendAvatarsSchema } from "../lib/avatar-compress-contracts.ts";
import {
  deleteFriendMediaRefsBatch,
  isLocalAvatarCandidate,
  syncFriendAvatarRef,
} from "./friends-avatar-ops.ts";
import {
  LOCALIZE_AVATARS_QUEUE_CHUNK,
  LOCALIZE_AVATARS_QUEUE_TASK,
  LOCALIZE_AVATARS_QUEUE_THRESHOLD,
  localizeFriendAvatars,
} from "./friends-avatars.ts";
import { checkAllFriendsHealth } from "./friends-health.ts";
import { recompressFriendAvatarsByIds } from "./friends-recompress.ts";
import {
  FRIENDS_LEGACY_ORDER_BY,
  FRIENDS_ORDER_BY,
  isMissingRankKeyError,
  reorderFriend,
  resolveNextAppendRankKey,
} from "./friends-reorder.ts";
import { toFriendDto, validateAvatarUrl, validateHttpUrl } from "./routes-public.ts";

function normalizeOptionalRssUrl(raw: string | null | undefined): string | null | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw?.trim();
  return trimmed ? validateHttpUrl(trimmed) : null;
}

export function createAdminFriendsRoutes(emit?: PluginRuntimeContext["emit"]) {
  const app = new Router<ServerEnv>();
  app.use("*", requirePermission("friends:manage"));
  app.use("*", cacheScopeMiddleware("friends"));

  const syncAvatarRefs = (
    c: { get: (k: "rawDb") => D1Database },
    id: number,
    name: string,
    avatarUrl?: string,
  ) => syncFriendAvatarRef(c.get("rawDb"), emit, id, name, avatarUrl);

  app.get("/", async (c) => {
    const db = c.get("db");
    const statusParam = c.req.query("status");
    const validStatus = FRIEND_STATUSES.includes(statusParam as FriendStatus)
      ? (statusParam as FriendStatus)
      : null;
    const whereClause = validStatus ? " WHERE status = ?" : "";
    const bindArgs: unknown[] = validStatus ? [validStatus] : [];
    const pagination = parseOptionalPagination(c, { defaultLimit: 20, maxLimit: 100 });

    const runList = (orderBy: string) => {
      const countStmt = db
        .prepare(`SELECT COUNT(*) AS total FROM friends${whereClause}`)
        .bind(...bindArgs);
      const listStmt = db
        .prepare(
          `SELECT * FROM friends${whereClause} ORDER BY ${orderBy}${pagination ? " LIMIT ? OFFSET ?" : ""}`,
        )
        .bind(...(pagination ? [...bindArgs, pagination.limit, pagination.offset] : bindArgs));
      return db.batch([countStmt, listStmt]);
    };

    let countRes: D1Result<unknown> | undefined;
    let listRes: D1Result<unknown> | undefined;
    try {
      [countRes, listRes] = await runList(FRIENDS_ORDER_BY);
    } catch (err) {
      if (!isMissingRankKeyError(err)) throw err;
      [countRes, listRes] = await runList(FRIENDS_LEGACY_ORDER_BY);
    }
    const total = Number((countRes?.results?.[0] as { total?: number } | undefined)?.total ?? 0);
    const rows = (listRes?.results ?? []) as TableRow<"friends">[];
    return c.json({ items: rows.map(toFriendDto), total });
  });

  app.post("/", validateJson(AdminFriendSchema, "friends.invalidPayload"), async (c) => {
    const db = c.get("db");
    const input = c.req.valid<InferOutput<typeof AdminFriendSchema>>("json");
    const siteUrl = validateHttpUrl(input.siteUrl);
    const avatarUrl = validateAvatarUrl(input.avatarUrl);
    const rssUrl = normalizeOptionalRssUrl(input.rssUrl) ?? null;
    const nowIso = new Date().toISOString();
    const rankKey = await resolveNextAppendRankKey(db);

    const checkMediaRef = !isLocalAvatarCandidate(avatarUrl);
    const insertStmts: D1PreparedStatement[] = [
      prepInsert(
        db,
        "friends",
        {
          name: input.name,
          description: input.description,
          avatar_url: avatarUrl,
          site_url: siteUrl,
          rss_url: rssUrl,
          status: input.status,
          sort_order: input.sortOrder,
          ...(rankKey !== null ? { rank_key: rankKey } : {}),
          health_status: "unknown",
          created_at: nowIso,
          updated_at: nowIso,
        },
        { returning: true },
      ),
      prepareCacheEpochBumpStatement(db, nowIso),
    ];
    if (checkMediaRef) {
      insertStmts.push(
        db.prepare("SELECT 1 AS hit FROM media_assets WHERE url = ? LIMIT 1").bind(avatarUrl),
      );
    }
    const results = await db.batch(insertStmts);

    const row = results[0]?.results?.[0] as TableRow<"friends">;
    const hasMatchedAsset = checkMediaRef ? Boolean(results[2]?.results?.[0]) : true;
    if (hasMatchedAsset) {
      await syncAvatarRefs(c, row.id, row.name, row.avatar_url);
    }
    const cacheEpoch = parseCacheEpochFromBatchResult(
      results[1] as D1Result<{ value_json?: string }>,
    );
    return c.json({ friend: toFriendDto(row), cacheEpoch }, 201);
  });

  app.post("/check-health", async (c) => {
    const db = c.get("db");
    const results = await checkAllFriendsHealth(db, {
      selfHost: new URL(c.req.url).hostname,
    });
    return c.json({ checked: results.length, results });
  });

  app.post("/reorder", validateJson(ReorderFriendSchema, "friends.invalidPayload"), async (c) => {
    const input = c.req.valid<InferOutput<typeof ReorderFriendSchema>>("json");
    const result = await reorderFriend(c.get("db"), input);
    setCacheScope(c, "friends");
    return c.json(result);
  });

  app.post("/batch", validateJson(BatchFriendsSchema, "friends.invalidBatchPayload"), async (c) => {
    const rawDb = c.get("rawDb");
    const input = c.req.valid<InferOutput<typeof BatchFriendsSchema>>("json");
    const uniqueIds = [...new Set(input.ids)];
    const chunks = chunkArray(uniqueIds, 80);
    const nowIso = new Date().toISOString();
    const epochStmt = prepareCacheEpochBumpStatement(rawDb, nowIso);

    const stmts = chunks.map((chunk) => {
      const placeholders = chunk.map(() => "?").join(", ");
      if (input.action === "delete") {
        return rawDb
          .prepare(`DELETE FROM friends WHERE id IN (${placeholders}) RETURNING id`)
          .bind(...chunk);
      }
      const status: FriendStatus = input.action === "approve" ? "approved" : "rejected";
      return rawDb
        .prepare(
          `UPDATE friends SET status = ?, updated_at = ? WHERE id IN (${placeholders}) AND status != ? RETURNING id`,
        )
        .bind(status, nowIso, ...chunk, status);
    });

    const batchResults = await rawDb.batch([...stmts, epochStmt]);
    const affectedIds: number[] = [];
    for (let i = 0; i < stmts.length; i++) {
      for (const row of (batchResults[i]?.results ?? []) as Array<{ id?: number }>) {
        if (typeof row.id === "number") affectedIds.push(row.id);
      }
    }
    if (input.action === "delete" && affectedIds.length > 0) {
      await deleteFriendMediaRefsBatch(rawDb, affectedIds);
    }
    const cacheEpoch = parseCacheEpochFromBatchResult(
      batchResults[batchResults.length - 1] as D1Result<{ value_json?: string }> | undefined,
    );

    return c.json({
      ok: true,
      action: input.action,
      affectedCount: affectedIds.length,
      affectedIds,
      cacheEpoch,
    } satisfies BatchFriendsResponse);
  });

  app.post(
    "/localize-avatars",
    validateJson(LocalizeFriendAvatarsSchema, "friends.invalidBatchPayload"),
    async (c) => {
      const input = c.req.valid<InferOutput<typeof LocalizeFriendAvatarsSchema>>("json");
      const uniqueIds = [...new Set(input.ids)];
      if (uniqueIds.length > LOCALIZE_AVATARS_QUEUE_THRESHOLD && resolveTaskQueue(c.env)) {
        const selfOrigin = new URL(c.req.url).origin;
        const uploaderId = c.get("user")?.id ?? null;
        const tasks = chunkArray(uniqueIds, LOCALIZE_AVATARS_QUEUE_CHUNK).map((chunk) => ({
          type: LOCALIZE_AVATARS_QUEUE_TASK,
          data: { ids: chunk, selfOrigin, uploaderId },
        }));
        await enqueueTaskBatch(c.env, tasks);
        setCacheScope(c, "none");
        return c.json(
          {
            ok: true,
            mode: "queue" as const,
            queuedCount: uniqueIds.length,
            localizedCount: 0,
            skippedCount: 0,
            failedCount: 0,
            results: [],
            cacheEpoch: 0,
          } satisfies LocalizeFriendAvatarsResponse,
          202,
        );
      }

      const result = await localizeFriendAvatars(c, uniqueIds, { emit });
      if (result.localizedCount === 0) {
        setCacheScope(c, "none");
      }
      return c.json(result);
    },
  );

  app.post(
    "/recompress-avatars",
    validateJson(RecompressFriendAvatarsSchema, "friends.invalidBatchPayload"),
    async (c) => {
      const input = c.req.valid<InferOutput<typeof RecompressFriendAvatarsSchema>>("json");
      const result = await recompressFriendAvatarsByIds(
        {
          db: c.get("db"),
          rawDb: c.get("rawDb"),
          env: c.env,
          selfOrigin: new URL(c.req.url).origin,
          uploaderId: c.get("user")?.id ?? null,
          context: c,
        },
        { ids: input.ids, force: input.force, allowQueue: true, emit },
      );
      if (result.mode === "queue") {
        setCacheScope(c, "none");
        return c.json(result, 202);
      }
      if (result.mode === "browser" || (result.compressedCount ?? 0) === 0) {
        setCacheScope(c, "none");
      }
      return c.json(result);
    },
  );

  app.patch("/:id", validateJson(UpdateFriendSchema, "friends.invalidUpdatePayload"), async (c) => {
    const id = parseIdParam(c, "id", "friends.invalidId");
    const db = c.get("db");
    const input = c.req.valid<InferOutput<typeof UpdateFriendSchema>>("json");
    const nowIso = new Date().toISOString();

    const results = await db.batch([
      prepUpdate(
        db,
        "friends",
        {
          updated_at: nowIso,
          name: input.name,
          description: input.description,
          avatar_url:
            input.avatarUrl !== undefined ? validateAvatarUrl(input.avatarUrl) : undefined,
          site_url: input.siteUrl !== undefined ? validateHttpUrl(input.siteUrl) : undefined,
          rss_url: normalizeOptionalRssUrl(input.rssUrl),
          status: input.status,
          sort_order: input.sortOrder,
        },
        { id },
        { returning: true },
      ),
      prepareCacheEpochBumpStatement(db, nowIso),
    ]);
    const updated = (results[0]?.results?.[0] ?? null) as TableRow<"friends"> | null;
    if (!updated) {
      throw new AppError("NOT_FOUND", 404, "friends.notFound");
    }
    if (input.avatarUrl !== undefined || input.name !== undefined) {
      await syncAvatarRefs(c, updated.id, updated.name, updated.avatar_url);
    }
    const cacheEpoch = parseCacheEpochFromBatchResult(
      results[1] as D1Result<{ value_json?: string }>,
    );
    return c.json({ friend: toFriendDto(updated), cacheEpoch });
  });

  app.delete("/:id", async (c) => {
    const id = parseIdParam(c, "id", "friends.invalidId");
    const db = c.get("db");
    const nowIso = new Date().toISOString();
    const results = await db.batch([
      prepDelete(db, "friends", { id }, { returning: true }),
      prepareCacheEpochBumpStatement(db, nowIso),
    ]);
    const deleted = results[0]?.results?.[0];
    if (!deleted) {
      throw new AppError("NOT_FOUND", 404, "friends.notFound");
    }
    await deleteFriendMediaRefsBatch(c.get("rawDb"), [id]);

    const cacheEpoch = parseCacheEpochFromBatchResult(
      results[1] as D1Result<{ value_json?: string }>,
    );
    return c.json({ ok: true, cacheEpoch });
  });

  return app;
}
