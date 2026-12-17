import {
  AdminCreateCommentSchema,
  type BatchCommentsResponse,
  BatchCommentsSchema,
  COMMENT_STATUSES,
  type CommentDTO,
  type CommentStatus,
  type InferOutput,
  ModerateCommentSchema,
} from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import { parseCacheEpochFromBatchResult, prepareCacheEpochBumpStatement } from "@openrin/core";
import {
  batchStatements,
  chunkArray,
  collectReturningIds,
  prepInsert,
  prepUpdate,
  type TableRow,
} from "@openrin/db";
import type { PluginRuntimeContext } from "@openrin/plugin-kernel/server";
import type { ServerEnv } from "@openrin/server";
import { requirePermission } from "@openrin/server/auth";
import { cacheScopeMiddleware } from "@openrin/server/cache-scope";
import { AppError, validateJson } from "@openrin/server/errors";
import { parseIdParam, parseOptionalPagination } from "@openrin/server/utils";
import {
  type AdminCommentRow,
  type EntrySummaryRow,
  mapAdminCommentRow,
  mapEntrySummaryRow,
  sanitizeUrl,
} from "./mappers.ts";

export function createAdminCommentsRoutes(emit?: PluginRuntimeContext["emit"]) {
  const app = new Router<ServerEnv>();
  app.use("*", requirePermission("comments:moderate"));
  app.use("*", cacheScopeMiddleware("full"));

  app.get("/entries", async (c) => {
    const res = await c
      .get("rawDb")
      .prepare(
        "SELECT c.entry_id, e.slug AS entry_slug, e.type AS entry_type, " +
          "COALESCE(t.title, e.slug) AS entry_title, COUNT(*) AS total_count, " +
          "SUM(CASE WHEN c.status = 'pending' THEN 1 ELSE 0 END) AS pending_count, " +
          "SUM(CASE WHEN c.status = 'approved' THEN 1 ELSE 0 END) AS approved_count, " +
          "SUM(CASE WHEN c.status = 'rejected' THEN 1 ELSE 0 END) AS rejected_count, " +
          "MAX(c.created_at) AS latest_comment_at FROM comments c " +
          "INNER JOIN entries e ON c.entry_id = e.id " +
          "LEFT JOIN entry_translations t ON t.id = (SELECT t2.id FROM entry_translations t2 WHERE t2.entry_id = c.entry_id ORDER BY t2.sort_order ASC, t2.id ASC LIMIT 1) " +
          "GROUP BY c.entry_id ORDER BY latest_comment_at DESC",
      )
      .all<EntrySummaryRow>();

    return c.json({ items: (res.results ?? []).map(mapEntrySummaryRow) });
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
      `FROM comments c INNER JOIN entries e ON c.entry_id = e.id LEFT JOIN users u ON c.user_id = u.id ${whereClause} ` +
      `ORDER BY c.created_at DESC, c.id DESC ${pagination ? "LIMIT ? OFFSET ?" : "LIMIT 200"}`;

    const [countRes, result] = await rawDb.batch([
      rawDb.prepare(countSql).bind(...bindArgs),
      rawDb
        .prepare(listSql)
        .bind(...(pagination ? [...bindArgs, pagination.limit, pagination.offset] : bindArgs)),
    ]);
    const total = Number((countRes?.results?.[0] as { total?: number } | undefined)?.total ?? 0);
    const items = ((result?.results ?? []) as AdminCommentRow[]).map(mapAdminCommentRow);
    return c.json({ items, total });
  });

  app.post(
    "/batch",
    validateJson(BatchCommentsSchema, "comments.invalidBatchPayload"),
    async (c) => {
      const rawDb = c.get("rawDb");
      const input = c.req.valid<InferOutput<typeof BatchCommentsSchema>>("json");
      const chunks = chunkArray([...new Set(input.ids)], 80);
      const nowIso = new Date().toISOString();
      const epochStmt = prepareCacheEpochBumpStatement(rawDb, nowIso);

      let batchResults: D1Result[];
      let resultOffset = 0;

      if (input.action === "delete") {
        const detachStmts = chunks.map((chunk) =>
          rawDb
            .prepare(
              `UPDATE comments SET parent_id = NULL WHERE parent_id IN (${chunk.map(() => "?").join(", ")})`,
            )
            .bind(...chunk),
        );
        const deleteStmts = chunks.map((chunk) =>
          rawDb
            .prepare(
              `DELETE FROM comments WHERE id IN (${chunk.map(() => "?").join(", ")}) RETURNING id`,
            )
            .bind(...chunk),
        );
        batchResults = await rawDb.batch([...detachStmts, ...deleteStmts, epochStmt]);
        resultOffset = detachStmts.length;
      } else {
        const targetStatus: CommentStatus = input.action === "approve" ? "approved" : "rejected";
        const updateStmts = chunks.map((chunk) =>
          rawDb
            .prepare(
              `UPDATE comments SET status = ?, updated_at = ? WHERE id IN (${chunk.map(() => "?").join(", ")}) RETURNING id`,
            )
            .bind(targetStatus, nowIso, ...chunk),
        );
        batchResults = await rawDb.batch([...updateStmts, epochStmt]);
      }

      const affectedIds = collectReturningIds(batchResults, resultOffset, chunks.length);
      if (input.action === "delete" && affectedIds.length > 0) {
        try {
          await batchStatements(
            rawDb,
            chunkArray(affectedIds, 80).map((chunk) =>
              rawDb
                .prepare(
                  `DELETE FROM media_references WHERE ref_kind = 'comment' AND ref_id IN (${chunk.map(() => "?").join(", ")})`,
                )
                .bind(...chunk),
            ),
          );
        } catch (err) {
          if (!String(err).includes("no such table")) throw err;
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
    if (!(lookupRes[0]?.results?.[0] as { id?: number } | undefined)?.id) {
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
          guest_website: sanitizeUrl(input.guestWebsite) ?? "",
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
    await emit?.parallel(
      "media:sync-references" as never,
      {
        db: rawDb,
        refKind: "comment",
        refId: inserted.id,
        refLabel: `#${inserted.id}`,
        texts: [inserted.content],
      } as never,
    );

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
      const patch: Partial<TableRow<"comments">> = {};

      if (input.status !== undefined) patch.status = input.status;
      if (input.content !== undefined) patch.content = input.content;
      if (input.guestName !== undefined) patch.guest_name = input.guestName;
      if (input.guestEmail !== undefined) patch.guest_email = input.guestEmail;
      if (input.guestWebsite !== undefined) {
        patch.guest_website = sanitizeUrl(input.guestWebsite) ?? "";
      }
      if (input.createdAt !== undefined) {
        const parsedDate = new Date(input.createdAt);
        if (Number.isNaN(parsedDate.getTime())) {
          throw new AppError("VALIDATION_ERROR", 400, "comments.invalidModerationPayload");
        }
        patch.created_at = parsedDate.toISOString();
      }
      if (Object.keys(patch).length === 0) {
        throw new AppError("VALIDATION_ERROR", 400, "comments.invalidModerationPayload");
      }

      const nowIso = new Date().toISOString();
      patch.updated_at = nowIso;

      const batchResults = await rawDb.batch([
        prepUpdate(rawDb, "comments", patch, { id }, { returning: true }),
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
        await emit?.parallel(
          "media:sync-references" as never,
          {
            db: rawDb,
            refKind: "comment",
            refId: updatedRow.id,
            refLabel: `#${updatedRow.id}`,
            texts: [updatedRow.content],
          } as never,
        );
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
      throw new AppError("NOT_FOUND", 404, "comments.notFound");
    }

    const cacheEpoch = parseCacheEpochFromBatchResult(
      batchResults[2] as D1Result<{ value_json?: string }> | undefined,
    );
    const extractedKeys =
      ((await emit?.bail(
        "media:extract-keys" as never,
        {
          texts: [deletedRow.content],
        } as never,
      )) as string[] | undefined) ?? [];
    if (extractedKeys.length > 0) {
      await emit?.parallel(
        "media:sync-references" as never,
        {
          db: rawDb,
          refKind: "comment",
          refId: id,
          refLabel: "",
          texts: [],
        } as never,
      );
    }
    return c.json({ ok: true, entryId: deletedRow.entry_id, cacheEpoch });
  });

  return app;
}
