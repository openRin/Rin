import {
  type AdminCommentDTO,
  type AdminCommentEntrySummaryDTO,
  AdminCreateCommentSchema,
  type BatchCommentsResponse,
  BatchCommentsSchema,
  COMMENT_STATUSES,
  type CommentDTO,
  type CommentStatus,
  CreateCommentSchema,
  type InferOutput,
  ModerateCommentSchema,
} from "@openrin/contracts";
import {
  dispatchWebhook,
  PUBLIC_ENTRY_VIEWABLE_SQL,
  parseCacheEpochFromBatchResult,
  prepareCacheEpochBumpStatement,
  SETTING_KEYS,
} from "@openrin/core";
import { chunkArray, prepInsert, type TableRow } from "@openrin/db";
import {
  METRIC,
  normalizeRegionKey,
  recordAnalyticsEvent,
} from "@openrin/server/analytics-insights-core";
import {
  AppError,
  enqueueOrRunTask,
  extractReferencedMediaKeys,
  parseIdParam,
  parseOptionalPagination,
  Router,
  rateLimit,
  requireFeature,
  requirePermission,
  type ServerEnv,
  type StoredCommentsConfig,
  type StoredTurnstilePublic,
  type StoredWebhookConfig,
  safeJsonParse,
  syncMediaReferencesSafe,
  validateJson,
  verifyTurnstileWithConfig,
} from "@openrin/server/plugin-helpers";

function sanitizeUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export function createPublicCommentsRoutes() {
  const app = new Router<ServerEnv>();
  app.use("*", requireFeature("comments"));

  app.get("/entries", async (c) => {
    const rawDb = c.get("rawDb");
    interface EntrySummaryRow {
      entry_id: number;
      entry_slug: string;
      entry_type: "post" | "page";
      entry_title: string;
      total_count: number;
      pending_count: number;
      approved_count: number;
      rejected_count: number;
      latest_comment_at: string;
    }

    const res = await rawDb
      .prepare(
        "SELECT c.entry_id, e.slug AS entry_slug, e.type AS entry_type, " +
          "COALESCE(t.title, e.slug) AS entry_title, " +
          "COUNT(*) AS total_count, " +
          "SUM(CASE WHEN c.status = 'pending' THEN 1 ELSE 0 END) AS pending_count, " +
          "SUM(CASE WHEN c.status = 'approved' THEN 1 ELSE 0 END) AS approved_count, " +
          "SUM(CASE WHEN c.status = 'rejected' THEN 1 ELSE 0 END) AS rejected_count, " +
          "MAX(c.created_at) AS latest_comment_at " +
          "FROM comments c " +
          "INNER JOIN entries e ON c.entry_id = e.id " +
          "LEFT JOIN entry_translations t ON t.id = (SELECT t2.id FROM entry_translations t2 WHERE t2.entry_id = c.entry_id ORDER BY t2.sort_order ASC, t2.id ASC LIMIT 1) " +
          "GROUP BY c.entry_id " +
          "ORDER BY latest_comment_at DESC",
      )
      .all<EntrySummaryRow>();

    const items: AdminCommentEntrySummaryDTO[] = (res.results ?? []).map((r) => ({
      entryId: r.entry_id,
      entrySlug: r.entry_slug,
      entryTitle: r.entry_title,
      entryType: r.entry_type,
      totalCount: Number(r.total_count ?? 0),
      pendingCount: Number(r.pending_count ?? 0),
      approvedCount: Number(r.approved_count ?? 0),
      rejectedCount: Number(r.rejected_count ?? 0),
      latestCommentAt: r.latest_comment_at,
    }));

    return c.json({ items });
  });

  app.get("/", async (c) => {
    const entryId = Number.parseInt(c.req.query("entryId") ?? "", 10);
    if (!Number.isFinite(entryId) || entryId < 1) {
      throw new AppError("BAD_REQUEST", 400, "comments.validEntryIdRequired");
    }

    interface PublicCommentRow extends TableRow<"comments"> {
      user_display_name: string | null;
      user_avatar: string | null;
    }

    const rowsRes = await c
      .get("rawDb")
      .prepare(
        `SELECT c.*, u.display_name AS user_display_name, u.avatar_url AS user_avatar FROM comments c INNER JOIN entries e ON e.id = c.entry_id LEFT JOIN users u ON c.user_id = u.id WHERE c.entry_id = ? AND c.status = 'approved' AND ${PUBLIC_ENTRY_VIEWABLE_SQL} ORDER BY c.created_at ASC, c.id ASC`,
      )
      .bind(entryId)
      .all<PublicCommentRow>();
    const rows = rowsRes.results ?? [];

    const items: CommentDTO[] = rows.map((r) => ({
      id: r.id,
      entryId: r.entry_id,
      parentId: r.parent_id,
      authorName: r.user_display_name ?? (r.guest_name || "Guest"),
      authorAvatar: r.user_avatar ?? null,
      authorWebsite: r.guest_website || null,
      isRegisteredUser: Boolean(r.user_id),
      content: r.content,
      status: r.status as CommentStatus,
      createdAt: r.created_at,
    }));

    return c.json({ items });
  });

  app.post(
    "/",
    rateLimit({ scope: "comments:create", limit: 20, windowSec: 60, skipAdmin: true }),
    validateJson(CreateCommentSchema, "comments.invalidPayload"),
    async (c) => {
      const db = c.get("db");
      const input = c.req.valid<InferOutput<typeof CreateCommentSchema>>("json");
      const user = c.get("user");
      const isAdmin = user?.role === "admin";
      const hasParent = input.parentId !== null && input.parentId !== undefined;

      if (!user && !input.guestName.trim()) {
        throw new AppError("VALIDATION_ERROR", 400, "comments.guestNameRequired");
      }

      const host = c.get("pluginHost");
      if (host) {
        const decision = await host.kernel.events.bail("comment:before-create", {
          entryId: input.entryId,
          content: input.content,
          guestName: input.guestName,
          guestEmail: input.guestEmail,
        });
        if (decision && typeof decision === "object" && "reject" in decision && decision.reject) {
          throw new AppError(
            "FORBIDDEN",
            403,
            (decision as { reason?: string }).reason || "Comment rejected by plugin",
          );
        }
      }

      const preStmts: D1PreparedStatement[] = [
        db
          .prepare("SELECT key, value_json FROM site_settings WHERE key IN (?, ?, ?, ?, ?)")
          .bind(
            SETTING_KEYS.TURNSTILE_PUBLIC,
            SETTING_KEYS.TURNSTILE_SECRET,
            SETTING_KEYS.COMMENTS_CONFIG,
            SETTING_KEYS.WEBHOOK_CONFIG,
            SETTING_KEYS.MODULES_STATES,
          ),
        db
          .prepare(
            `SELECT e.id, e.slug, e.type, e.status FROM entries e WHERE e.id = ? AND ${PUBLIC_ENTRY_VIEWABLE_SQL} LIMIT 1`,
          )
          .bind(input.entryId),
      ];
      if (hasParent) {
        preStmts.push(
          db
            .prepare(
              "SELECT id FROM comments WHERE id = ? AND entry_id = ? AND status = 'approved' LIMIT 1",
            )
            .bind(input.parentId, input.entryId),
        );
      }

      const preResults = await db.batch(preStmts);
      const settingsRows = (preResults[0]?.results ?? []) as Array<{
        key: string;
        value_json: string;
      }>;
      const settingsMap = new Map(settingsRows.map((r) => [r.key, r.value_json]));

      if (!isAdmin) {
        const turnstilePub = safeJsonParse<StoredTurnstilePublic>(
          settingsMap.get(SETTING_KEYS.TURNSTILE_PUBLIC),
          { enabled: false, siteKey: "" },
        );
        const turnstileSecret = safeJsonParse<string>(
          settingsMap.get(SETTING_KEYS.TURNSTILE_SECRET),
          "",
        );
        await verifyTurnstileWithConfig(
          turnstilePub,
          turnstileSecret,
          input.turnstileToken,
          c.req.header("CF-Connecting-IP") ?? undefined,
        );
      }

      const entry = (preResults[1]?.results?.[0] ?? null) as {
        id: number;
        slug: string;
        type: string;
        status: string;
      } | null;
      if (!entry) {
        throw new AppError("NOT_FOUND", 404, "entries.publishedNotFound");
      }

      if (hasParent && !preResults[2]?.results?.[0]) {
        throw new AppError("BAD_REQUEST", 400, "comments.invalidParent");
      }

      const commentsCfg = safeJsonParse<StoredCommentsConfig>(
        settingsMap.get(SETTING_KEYS.COMMENTS_CONFIG),
        { requireApproval: false },
      );

      const status: CommentStatus =
        commentsCfg.requireApproval && !isAdmin ? "pending" : "approved";
      const safeWebsite = sanitizeUrl(input.guestWebsite) ?? "";
      const nowIso = new Date().toISOString();

      const writeStmts: D1PreparedStatement[] = [
        prepInsert(
          db,
          "comments",
          {
            entry_id: input.entryId,
            user_id: user ? user.id : null,
            parent_id: input.parentId ?? null,
            guest_name: user ? user.displayName : input.guestName.trim(),
            guest_email: user ? (user.email ?? "") : input.guestEmail.trim(),
            guest_website: safeWebsite,
            content: input.content.trim(),
            status,
            created_at: nowIso,
            updated_at: nowIso,
          },
          { returning: true },
        ),
      ];
      if (status === "approved") {
        writeStmts.push(prepareCacheEpochBumpStatement(db, nowIso));
      }

      const writeResults = await db.batch(writeStmts);
      const row = writeResults[0]?.results?.[0] as TableRow<"comments">;
      await syncMediaReferencesSafe(c.get("rawDb"), "comment", row.id, `#${row.id}`, [row.content]);

      const dto: CommentDTO = {
        id: row.id,
        entryId: row.entry_id,
        parentId: row.parent_id,
        authorName: user ? user.displayName : row.guest_name,
        authorAvatar: user?.avatarUrl ?? null,
        authorWebsite: row.guest_website || null,
        isRegisteredUser: Boolean(user),
        content: row.content,
        status: row.status as CommentStatus,
        createdAt: row.created_at,
      };

      const webhookCfg = safeJsonParse<StoredWebhookConfig>(
        settingsMap.get(SETTING_KEYS.WEBHOOK_CONFIG),
        { url: "", secret: "" },
      );
      if (webhookCfg.url) {
        await enqueueOrRunTask(
          c.env,
          c.executionCtx,
          {
            type: "webhook",
            data: {
              event: "comment.created",
              payload: { comment: dto, entrySlug: entry.slug },
            },
          },
          async (task) => {
            await dispatchWebhook(
              webhookCfg,
              String(task.data.event ?? "comment.created"),
              (task.data.payload as Record<string, unknown>) ?? {},
            );
          },
        );
      }

      const modStates = safeJsonParse<Record<string, boolean>>(
        settingsMap.get(SETTING_KEYS.MODULES_STATES),
        {},
      );
      if (modStates["analytics-insights"] !== false) {
        const rawDb = c.get("rawDb");
        const ip =
          c.req.header("cf-connecting-ip") ??
          c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ??
          "anon";
        const region = normalizeRegionKey(c.req.raw);
        const pagePath = entry.type === "page" ? `/${entry.slug}` : `/post/${entry.slug}`;
        const insightPromise = recordAnalyticsEvent(
          rawDb,
          {
            metric: METRIC.COMMENT,
            pagePath,
            ip,
            region,
            entryId: input.entryId,
          },
          c.env,
        ).catch(() => {});

        const insightCtx = c.executionCtx;
        if (insightCtx && typeof insightCtx.waitUntil === "function") {
          insightCtx.waitUntil(insightPromise);
        } else {
          await insightPromise;
        }
      }

      return c.json({ comment: dto }, 201);
    },
  );

  return app;
}

export function createAdminCommentsRoutes() {
  const app = new Router<ServerEnv>();
  app.use("*", requirePermission("comments:moderate"));
  app.use("*", requireFeature("comments"));

  app.get("/entries", async (c) => {
    const rawDb = c.get("rawDb");
    interface EntrySummaryRow {
      entry_id: number;
      entry_slug: string;
      entry_type: "post" | "page";
      entry_title: string;
      total_count: number;
      pending_count: number;
      approved_count: number;
      rejected_count: number;
      latest_comment_at: string;
    }

    const res = await rawDb
      .prepare(
        "SELECT c.entry_id, e.slug AS entry_slug, e.type AS entry_type, " +
          "COALESCE(t.title, e.slug) AS entry_title, " +
          "COUNT(*) AS total_count, " +
          "SUM(CASE WHEN c.status = 'pending' THEN 1 ELSE 0 END) AS pending_count, " +
          "SUM(CASE WHEN c.status = 'approved' THEN 1 ELSE 0 END) AS approved_count, " +
          "SUM(CASE WHEN c.status = 'rejected' THEN 1 ELSE 0 END) AS rejected_count, " +
          "MAX(c.created_at) AS latest_comment_at " +
          "FROM comments c " +
          "INNER JOIN entries e ON c.entry_id = e.id " +
          "LEFT JOIN entry_translations t ON t.id = (SELECT t2.id FROM entry_translations t2 WHERE t2.entry_id = c.entry_id ORDER BY t2.sort_order ASC, t2.id ASC LIMIT 1) " +
          "GROUP BY c.entry_id " +
          "ORDER BY latest_comment_at DESC",
      )
      .all<EntrySummaryRow>();

    const items: AdminCommentEntrySummaryDTO[] = (res.results ?? []).map((r) => ({
      entryId: r.entry_id,
      entrySlug: r.entry_slug,
      entryTitle: r.entry_title,
      entryType: r.entry_type,
      totalCount: Number(r.total_count ?? 0),
      pendingCount: Number(r.pending_count ?? 0),
      approvedCount: Number(r.approved_count ?? 0),
      rejectedCount: Number(r.rejected_count ?? 0),
      latestCommentAt: r.latest_comment_at,
    }));

    return c.json({ items });
  });

  app.get("/", async (c) => {
    const rawDb = c.get("rawDb");
    const statusParam = c.req.query("status");
    const validStatus = COMMENT_STATUSES.includes(statusParam as CommentStatus)
      ? (statusParam as CommentStatus)
      : null;
    const entryIdParam = Number.parseInt(c.req.query("entryId") ?? "", 10);
    const validEntryId = Number.isFinite(entryIdParam) && entryIdParam >= 1 ? entryIdParam : null;

    const conditions: string[] = [];
    const bindArgs: unknown[] = [];
    if (validStatus) {
      conditions.push("c.status = ?");
      bindArgs.push(validStatus);
    }
    if (validEntryId !== null) {
      conditions.push("c.entry_id = ?");
      bindArgs.push(validEntryId);
    }
    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const pagination = parseOptionalPagination(c, { defaultLimit: 20, maxLimit: 100 });

    const countSql = `SELECT COUNT(*) AS total FROM comments c INNER JOIN entries e ON c.entry_id = e.id ${whereClause}`;
    const listSql =
      "SELECT c.id, c.entry_id, e.slug AS entry_slug, " +
      "COALESCE((SELECT t.title FROM entry_translations t WHERE t.entry_id = c.entry_id ORDER BY t.sort_order ASC, t.id ASC LIMIT 1), e.slug) AS entry_title, " +
      "c.parent_id, c.user_id, u.display_name AS user_display_name, u.avatar_url AS user_avatar, " +
      "c.guest_name, c.guest_email, c.guest_website, c.content, c.status, c.created_at " +
      "FROM comments c " +
      "INNER JOIN entries e ON c.entry_id = e.id " +
      "LEFT JOIN users u ON c.user_id = u.id " +
      `${whereClause} ` +
      "ORDER BY c.created_at DESC, c.id DESC " +
      (pagination ? "LIMIT ? OFFSET ?" : "LIMIT 200");

    interface AdminCommentRow {
      id: number;
      entry_id: number;
      entry_slug: string;
      entry_title: string;
      parent_id: number | null;
      user_id: number | null;
      user_display_name: string | null;
      user_avatar: string | null;
      guest_name: string;
      guest_email: string;
      guest_website: string;
      content: string;
      status: CommentStatus;
      created_at: string;
    }

    const countStmt = rawDb.prepare(countSql).bind(...bindArgs);
    const listStmt = rawDb
      .prepare(listSql)
      .bind(...(pagination ? [...bindArgs, pagination.limit, pagination.offset] : bindArgs));
    const [countRes, result] = await rawDb.batch([countStmt, listStmt]);
    const total = Number((countRes?.results?.[0] as { total?: number } | undefined)?.total ?? 0);

    const items: AdminCommentDTO[] = ((result?.results ?? []) as AdminCommentRow[]).map((r) => ({
      id: r.id,
      entryId: r.entry_id,
      entrySlug: r.entry_slug,
      entryTitle: r.entry_title,
      parentId: r.parent_id,
      authorName: r.user_display_name ?? (r.guest_name || "Guest"),
      authorAvatar: r.user_avatar ?? null,
      authorWebsite: r.guest_website || null,
      guestEmail: r.guest_email,
      isRegisteredUser: Boolean(r.user_id),
      content: r.content,
      status: r.status,
      createdAt: r.created_at,
    }));

    return c.json({ items, total });
  });

  app.post(
    "/batch",
    validateJson(BatchCommentsSchema, "comments.invalidBatchPayload"),
    async (c) => {
      const rawDb = c.get("rawDb");
      const input = c.req.valid<InferOutput<typeof BatchCommentsSchema>>("json");
      const uniqueIds = [...new Set(input.ids)];
      const chunks = chunkArray(uniqueIds, 80);
      const nowIso = new Date().toISOString();
      const epochStmt = prepareCacheEpochBumpStatement(rawDb, nowIso);

      let batchResults: D1Result[];
      let resultOffset = 0;

      if (input.action === "delete") {
        const detachStmts = chunks.map((chunk) => {
          const placeholders = chunk.map(() => "?").join(", ");
          return rawDb
            .prepare(`UPDATE comments SET parent_id = NULL WHERE parent_id IN (${placeholders})`)
            .bind(...chunk);
        });
        const deleteStmts = chunks.map((chunk) => {
          const placeholders = chunk.map(() => "?").join(", ");
          return rawDb
            .prepare(`DELETE FROM comments WHERE id IN (${placeholders}) RETURNING id`)
            .bind(...chunk);
        });
        batchResults = await rawDb.batch([...detachStmts, ...deleteStmts, epochStmt]);
        resultOffset = detachStmts.length;
      } else {
        const targetStatus: CommentStatus = input.action === "approve" ? "approved" : "rejected";
        const updateStmts = chunks.map((chunk) => {
          const placeholders = chunk.map(() => "?").join(", ");
          return rawDb
            .prepare(
              `UPDATE comments SET status = ?, updated_at = ? WHERE id IN (${placeholders}) RETURNING id`,
            )
            .bind(targetStatus, nowIso, ...chunk);
        });
        batchResults = await rawDb.batch([...updateStmts, epochStmt]);
      }

      const affectedIds: number[] = [];
      for (let i = resultOffset; i < resultOffset + chunks.length; i++) {
        const rows = (batchResults[i]?.results ?? []) as Array<{ id?: number }>;
        for (const row of rows) {
          if (typeof row.id === "number") {
            affectedIds.push(row.id);
          }
        }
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
      } satisfies BatchCommentsResponse);
    },
  );

  app.post("/", validateJson(AdminCreateCommentSchema, "comments.invalidPayload"), async (c) => {
    const rawDb = c.get("rawDb");
    const user = c.get("user")!;
    const input = c.req.valid<InferOutput<typeof AdminCreateCommentSchema>>("json");

    let createdAtIso = new Date().toISOString();
    if (input.createdAt) {
      const parsedDate = new Date(input.createdAt);
      if (Number.isNaN(parsedDate.getTime())) {
        throw new AppError("VALIDATION_ERROR", 400, "comments.invalidPayload");
      }
      createdAtIso = parsedDate.toISOString();
    }
    const nowIso = new Date().toISOString();

    const lookupStmts: D1PreparedStatement[] = [
      rawDb.prepare("SELECT id, slug FROM entries WHERE id = ? LIMIT 1").bind(input.entryId),
    ];
    if (input.parentId !== null) {
      lookupStmts.push(
        rawDb
          .prepare("SELECT id, entry_id FROM comments WHERE id = ? LIMIT 1")
          .bind(input.parentId),
      );
    }
    const lookupRes = await rawDb.batch(lookupStmts);
    const entryRow = lookupRes[0]?.results?.[0] as { id?: number; slug?: string } | undefined;
    if (!entryRow?.id) {
      throw new AppError("NOT_FOUND", 404, "entries.notFound");
    }
    if (input.parentId !== null) {
      const parentRow = lookupRes[1]?.results?.[0] as
        | { id?: number; entry_id?: number }
        | undefined;
      if (!parentRow?.id || parentRow.entry_id !== input.entryId) {
        throw new AppError("VALIDATION_ERROR", 400, "comments.invalidParent");
      }
    }

    const resolvedGuestName =
      input.guestName || (input.userId ? "" : user.displayName || user.username || "Admin");
    const batchResults = await rawDb.batch([
      prepInsert(
        rawDb,
        "comments",
        {
          entry_id: input.entryId,
          user_id: input.userId,
          parent_id: input.parentId,
          guest_name: resolvedGuestName,
          guest_email: input.guestEmail,
          guest_website: input.guestWebsite,
          content: input.content,
          status: input.status,
          created_at: createdAtIso,
          updated_at: nowIso,
        },
        { returning: true },
      ),
      prepareCacheEpochBumpStatement(rawDb, nowIso),
    ]);

    const inserted = batchResults[0]?.results?.[0] as TableRow<"comments"> | undefined;
    if (!inserted) {
      throw new AppError("INTERNAL_ERROR", 500, "common.error");
    }
    const cacheEpoch = parseCacheEpochFromBatchResult(
      batchResults[1] as D1Result<{ value_json?: string }> | undefined,
    );
    await syncMediaReferencesSafe(rawDb, "comment", inserted.id, `#${inserted.id}`, [
      inserted.content,
    ]);

    const dto: CommentDTO = {
      id: inserted.id,
      entryId: inserted.entry_id,
      parentId: inserted.parent_id,
      authorName: inserted.guest_name || user.displayName || "Guest",
      authorAvatar: null,
      authorWebsite: inserted.guest_website || null,
      isRegisteredUser: Boolean(inserted.user_id),
      content: inserted.content,
      status: inserted.status as CommentStatus,
      createdAt: inserted.created_at,
    };
    return c.json({ comment: dto, cacheEpoch }, 201);
  });

  app.patch(
    "/:id",
    validateJson(ModerateCommentSchema, "comments.invalidModerationPayload"),
    async (c) => {
      const id = parseIdParam(c, "id", "comments.invalidId");

      const rawDb = c.get("rawDb");
      const input = c.req.valid<InferOutput<typeof ModerateCommentSchema>>("json");
      const sets: string[] = [];
      const args: unknown[] = [];

      if (input.status !== undefined) {
        sets.push("status = ?");
        args.push(input.status);
      }
      if (input.content !== undefined) {
        sets.push("content = ?");
        args.push(input.content);
      }
      if (input.guestName !== undefined) {
        sets.push("guest_name = ?");
        args.push(input.guestName);
      }
      if (input.guestEmail !== undefined) {
        sets.push("guest_email = ?");
        args.push(input.guestEmail);
      }
      if (input.guestWebsite !== undefined) {
        sets.push("guest_website = ?");
        args.push(input.guestWebsite);
      }
      if (input.createdAt !== undefined) {
        const parsedDate = new Date(input.createdAt);
        if (Number.isNaN(parsedDate.getTime())) {
          throw new AppError("VALIDATION_ERROR", 400, "comments.invalidModerationPayload");
        }
        sets.push("created_at = ?");
        args.push(parsedDate.toISOString());
      }

      if (sets.length === 0) {
        throw new AppError("VALIDATION_ERROR", 400, "comments.invalidModerationPayload");
      }

      const nowIso = new Date().toISOString();
      sets.push("updated_at = ?");
      args.push(nowIso, id);

      const batchResults = await rawDb.batch([
        rawDb
          .prepare(
            `UPDATE comments SET ${sets.join(", ")} WHERE id = ? RETURNING id, entry_id, parent_id, user_id, guest_name, guest_email, guest_website, content, status, created_at`,
          )
          .bind(...args),
        prepareCacheEpochBumpStatement(rawDb, nowIso),
      ]);

      const updatedRow = batchResults[0]?.results?.[0] as TableRow<"comments"> | undefined;
      if (!updatedRow?.id) {
        throw new AppError("NOT_FOUND", 404, "comments.notFound");
      }

      const cacheEpoch = parseCacheEpochFromBatchResult(
        batchResults[1] as D1Result<{ value_json?: string }> | undefined,
      );
      if (input.content !== undefined) {
        await syncMediaReferencesSafe(rawDb, "comment", updatedRow.id, `#${updatedRow.id}`, [
          updatedRow.content,
        ]);
      }
      return c.json({
        ok: true,
        status: updatedRow.status as CommentStatus,
        content: updatedRow.content,
        entryId: updatedRow.entry_id,
        cacheEpoch,
      });
    },
  );

  app.delete("/:id", async (c) => {
    const id = parseIdParam(c, "id", "comments.invalidId");

    const rawDb = c.get("rawDb");
    const nowIso = new Date().toISOString();

    const batchResults = await rawDb.batch([
      rawDb.prepare("UPDATE comments SET parent_id = NULL WHERE parent_id = ?").bind(id),
      rawDb.prepare("DELETE FROM comments WHERE id = ? RETURNING id, entry_id, content").bind(id),
      prepareCacheEpochBumpStatement(rawDb, nowIso),
    ]);

    const deletedRow = batchResults[1]?.results?.[0] as
      | { id?: number; entry_id?: number; content?: string }
      | undefined;
    if (!deletedRow?.id) {
      throw new AppError("NOT_FOUND", 404, "Comment not found");
    }

    const cacheEpoch = parseCacheEpochFromBatchResult(
      batchResults[2] as D1Result<{ value_json?: string }> | undefined,
    );
    if (extractReferencedMediaKeys([deletedRow.content]).length > 0) {
      await syncMediaReferencesSafe(rawDb, "comment", id, "", []);
    }
    return c.json({ ok: true, entryId: deletedRow.entry_id, cacheEpoch });
  });

  return app;
}
