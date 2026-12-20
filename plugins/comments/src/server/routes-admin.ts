import {
  BLOG_SETTING_KEYS,
  COMMENT_STATUSES,
  type CommentStatus,
  ModerateCommentSchema,
  type StoredCommentsConfig,
} from "@openrin/blog-core/contracts";
import type { InferOutput } from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import { parseCacheEpochFromBatchResult, prepareCacheEpochBumpStatement } from "@openrin/core";
import { prepUpdate, type TableRow } from "@openrin/db";
import type { PluginRuntimeContext } from "@openrin/plugin-kernel/server";
import type { ServerEnv } from "@openrin/server";
import { requirePermission } from "@openrin/server/auth";
import { resourceCacheScope, setCacheScope } from "@openrin/server/cache-scope";
import { AppError, validateJson } from "@openrin/server/errors";
import { parseIdParam, parseOptionalPagination, safeJsonParse } from "@openrin/server/utils";
import { enqueueApprovedCommentNotifications } from "./comment-notifications.ts";
import {
  type AdminCommentRow,
  type EntrySummaryRow,
  mapAdminCommentRow,
  mapEntrySummaryRow,
  sanitizeUrl,
} from "./mappers.ts";
import { registerAdminCommentWriteRoutes } from "./routes-admin-create.ts";
import { DEFAULT_COMMENTS_CONFIG, normalizeCommentsConfig } from "./settings.ts";

export function createAdminCommentsRoutes(emit?: PluginRuntimeContext["emit"]) {
  const app = new Router<ServerEnv>();
  app.use("*", requirePermission("comments:moderate"));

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
      "SELECT c.id, c.entry_id, e.slug AS entry_slug, e.type AS entry_type, " +
      "COALESCE((SELECT t.title FROM entry_translations t WHERE t.entry_id = c.entry_id ORDER BY t.sort_order ASC, t.id ASC LIMIT 1), e.slug) AS entry_title, " +
      "c.parent_id, c.user_id, u.display_name AS user_display_name, u.avatar_url AS user_avatar, " +
      "c.guest_name, c.guest_email, c.guest_website, c.content, c.status, c.created_at " +
      `FROM comments c INNER JOIN entries e ON c.entry_id = e.id LEFT JOIN users u ON c.user_id = u.id ${whereClause} ` +
      `ORDER BY c.created_at DESC, c.id DESC ${pagination ? "LIMIT ? OFFSET ?" : "LIMIT 200"}`;

    const [countRes, result, cfgRes] = await rawDb.batch([
      rawDb.prepare(countSql).bind(...bindArgs),
      rawDb
        .prepare(listSql)
        .bind(...(pagination ? [...bindArgs, pagination.limit, pagination.offset] : bindArgs)),
      rawDb
        .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
        .bind(BLOG_SETTING_KEYS.COMMENTS_CONFIG),
    ]);
    const total = Number((countRes?.results?.[0] as { total?: number } | undefined)?.total ?? 0);
    const cfgRow = cfgRes?.results?.[0] as { value_json?: string } | undefined;
    const commentsCfg = normalizeCommentsConfig(
      safeJsonParse<Partial<StoredCommentsConfig>>(cfgRow?.value_json, DEFAULT_COMMENTS_CONFIG),
    );
    const items = ((result?.results ?? []) as AdminCommentRow[]).map((r) =>
      mapAdminCommentRow(r, commentsCfg),
    );
    return c.json({ items, total });
  });

  registerAdminCommentWriteRoutes(app, emit);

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

      const existing = await rawDb
        .prepare("SELECT status, entry_id FROM comments WHERE id = ? LIMIT 1")
        .bind(id)
        .first<{ status?: string; entry_id?: number }>();
      if (!existing) {
        throw new AppError("NOT_FOUND", 404, "comments.notFound");
      }
      const prevStatus = existing.status ?? null;
      const affectsPublic = prevStatus === "approved" || input.status === "approved";
      const stmts: D1PreparedStatement[] = [
        prepUpdate(rawDb, "comments", patch, { id }, { returning: true }),
      ];
      if (affectsPublic) {
        stmts.push(prepareCacheEpochBumpStatement(rawDb, nowIso));
      }
      const batchResults = await rawDb.batch(stmts);

      const updatedRow = batchResults[0]?.results?.[0] as TableRow<"comments"> | undefined;
      if (!updatedRow?.id) {
        throw new AppError("NOT_FOUND", 404, "comments.notFound");
      }

      const cacheEpoch = affectsPublic
        ? parseCacheEpochFromBatchResult(
            batchResults[1] as D1Result<{ value_json?: string }> | undefined,
          )
        : undefined;
      if (prevStatus === "pending" && updatedRow.status === "approved") {
        const siteOrigin = c.env.SITE_ORIGIN?.trim() || new URL(c.req.url).origin;
        await enqueueApprovedCommentNotifications(rawDb, c.env, [updatedRow.id], siteOrigin);
      }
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
      setCacheScope(c, affectsPublic ? resourceCacheScope("comment", updatedRow.entry_id) : "none");
      return c.json({
        ok: true,
        status: updatedRow.status as CommentStatus,
        content: updatedRow.content,
        entryId: updatedRow.entry_id,
        ...(cacheEpoch !== undefined ? { cacheEpoch } : {}),
      });
    },
  );

  app.delete("/:id", async (c) => {
    const id = parseIdParam(c, "id", "comments.invalidId");
    const rawDb = c.get("rawDb");
    const nowIso = new Date().toISOString();

    const existing = await rawDb
      .prepare("SELECT id, status FROM comments WHERE id = ? LIMIT 1")
      .bind(id)
      .first<{ id?: number; status?: string }>();
    if (!existing?.id) {
      throw new AppError("NOT_FOUND", 404, "comments.notFound");
    }
    const affectsPublic = existing.status === "approved";

    const deleteStmts: D1PreparedStatement[] = [
      rawDb.prepare("UPDATE comments SET parent_id = NULL WHERE parent_id = ?").bind(id),
      rawDb
        .prepare("DELETE FROM comments WHERE id = ? RETURNING id, entry_id, content, status")
        .bind(id),
    ];
    if (affectsPublic) {
      deleteStmts.push(prepareCacheEpochBumpStatement(rawDb, nowIso));
    }
    const batchResults = await rawDb.batch(deleteStmts);

    const deletedRow = batchResults[1]?.results?.[0] as
      | { id?: number; entry_id?: number; content?: string; status?: string }
      | undefined;
    if (!deletedRow?.id) {
      throw new AppError("NOT_FOUND", 404, "comments.notFound");
    }

    const cacheEpoch = affectsPublic
      ? parseCacheEpochFromBatchResult(
          batchResults[2] as D1Result<{ value_json?: string }> | undefined,
        )
      : undefined;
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
    setCacheScope(
      c,
      affectsPublic && deletedRow.entry_id
        ? resourceCacheScope("comment", deletedRow.entry_id)
        : "none",
    );
    return c.json({
      ok: true,
      entryId: deletedRow.entry_id,
      ...(cacheEpoch !== undefined ? { cacheEpoch } : {}),
    });
  });

  return app;
}
