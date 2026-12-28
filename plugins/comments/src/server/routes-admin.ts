import {
  BLOG_SETTING_KEYS,
  COMMENT_STATUSES,
  type CommentStatus,
  ModerateCommentSchema,
} from "@openrin/blog-core/contracts";
import type { InferOutput, RinD1Database } from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import {
  isMissingTableError,
  parseCacheEpochFromBatchResult,
  prepareCacheEpochBumpStatement,
} from "@openrin/core";
import { prepUpdate, type TableRow } from "@openrin/db";
import type { PluginRuntimeContext } from "@openrin/plugin-kernel/server";
import type { ServerEnv } from "@openrin/server";
import { requirePermission } from "@openrin/server/auth";
import { resolveTaskQueue } from "@openrin/server/bindings";
import { AppError, validateJson } from "@openrin/server/errors";
import { parseIdParam, parseOptionalPagination } from "@openrin/server/utils";
import { captureCommentWrites } from "../provenance.ts";
import { loadCommentImagesByCommentIds, serveAdminCommentImage } from "./comment-images.ts";
import { enqueueApprovedCommentNotifications } from "./comment-notifications.ts";
import {
  parseIsoDateOrThrow,
  resolveSiteOrigin,
  syncCommentMediaRefs,
} from "./comment-write-helpers.ts";
import { hydrateCommentDtos } from "./hydrate-comments.ts";
import {
  type AdminCommentRow,
  type EntrySummaryRow,
  mapAdminCommentRow,
  mapEntrySummaryRow,
  sanitizeUrl,
} from "./mappers.ts";
import { registerAdminCommentWriteRoutes } from "./routes-admin-create.ts";
import { parseCommentsConfigJson } from "./settings.ts";

export function createAdminCommentsRoutes(emit?: PluginRuntimeContext["emit"]) {
  const app = new Router<ServerEnv>();
  app.use("*", requirePermission("comments:moderate"));

  app.get("/images/:id", (c) => serveAdminCommentImage(c.get("rawDb"), c.req.param("id") ?? ""));

  app.get("/entries", async (c) => {
    const rawDb = c.get("rawDb");
    const pagination = parseOptionalPagination(c, { defaultLimit: 20, maxLimit: 100 });
    const limitSql = pagination ? " LIMIT ? OFFSET ?" : " LIMIT 200";
    const args = pagination ? [pagination.limit, pagination.offset] : [];
    const countStmt = rawDb.prepare("SELECT COUNT(DISTINCT entry_id) AS total FROM comments");
    const viewSql = `SELECT entry_id, entry_slug, entry_type, entry_title, total_count, pending_count, approved_count, rejected_count, latest_comment_at FROM v_comment_entry_summaries ORDER BY latest_comment_at DESC${limitSql}`;
    const fallbackSql =
      "SELECT agg.entry_id, e.slug AS entry_slug, e.type AS entry_type, " +
      "COALESCE((SELECT t2.title FROM entry_translations t2 WHERE t2.entry_id = agg.entry_id ORDER BY t2.sort_order ASC, t2.id ASC LIMIT 1), e.slug) AS entry_title, " +
      "agg.total_count, agg.pending_count, agg.approved_count, agg.rejected_count, agg.latest_comment_at " +
      "FROM (SELECT c.entry_id, COUNT(*) AS total_count, " +
      "COUNT(*) FILTER (WHERE c.status = 'pending') AS pending_count, " +
      "COUNT(*) FILTER (WHERE c.status = 'approved') AS approved_count, " +
      "COUNT(*) FILTER (WHERE c.status = 'rejected') AS rejected_count, " +
      "MAX(c.created_at) AS latest_comment_at FROM comments c GROUP BY c.entry_id) agg " +
      `INNER JOIN entries e ON agg.entry_id = e.id ORDER BY agg.latest_comment_at DESC${limitSql}`;
    let countRes: D1Result<unknown> | undefined;
    let res: D1Result<EntrySummaryRow> | undefined;
    try {
      [countRes, res] = (await rawDb.batch([countStmt, rawDb.prepare(viewSql).bind(...args)])) as [
        D1Result<unknown>,
        D1Result<EntrySummaryRow>,
      ];
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!/no such (?:table|view).*v_comment_entry_summaries/i.test(msg)) throw err;
      [countRes, res] = (await rawDb.batch([
        countStmt,
        rawDb.prepare(fallbackSql).bind(...args),
      ])) as [D1Result<unknown>, D1Result<EntrySummaryRow>];
    }

    const total = Number((countRes?.results?.[0] as { total?: number } | undefined)?.total ?? 0);
    return c.json({ items: (res?.results ?? []).map(mapEntrySummaryRow), total });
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

    const countSql = `SELECT COUNT(*) AS total FROM comments c ${whereClause}`;
    const listSql =
      "SELECT c.id, c.entry_id, e.slug AS entry_slug, e.type AS entry_type, " +
      "COALESCE((SELECT t.title FROM entry_translations t WHERE t.entry_id = c.entry_id ORDER BY t.sort_order ASC, t.id ASC LIMIT 1), e.slug) AS entry_title, " +
      "c.parent_id, c.user_id, u.display_name AS user_display_name, u.avatar_url AS user_avatar, " +
      "c.guest_name, c.guest_email, c.guest_website, c.content, c.status, c.created_at " +
      `FROM comments c INNER JOIN entries e ON c.entry_id = e.id LEFT JOIN users u ON c.user_id = u.id ${whereClause} ` +
      `ORDER BY c.created_at DESC, c.id DESC ${pagination ? "LIMIT ? OFFSET ?" : "LIMIT 200"}`;

    const pendingSql =
      validEntryId !== null
        ? "SELECT COUNT(*) AS pending_total FROM comments WHERE status = 'pending' AND entry_id = ?"
        : "SELECT COUNT(*) AS pending_total FROM comments WHERE status = 'pending'";
    const pendingArgs = validEntryId !== null ? [validEntryId] : [];

    const [countRes, pendingRes, result, cfgRes] = await rawDb.batch([
      rawDb.prepare(countSql).bind(...bindArgs),
      rawDb.prepare(pendingSql).bind(...pendingArgs),
      rawDb
        .prepare(listSql)
        .bind(...(pagination ? [...bindArgs, pagination.limit, pagination.offset] : bindArgs)),
      rawDb
        .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
        .bind(BLOG_SETTING_KEYS.COMMENTS_CONFIG),
    ]);
    const total = Number((countRes?.results?.[0] as { total?: number } | undefined)?.total ?? 0);
    const pendingCount = Number(
      (pendingRes?.results?.[0] as { pending_total?: number } | undefined)?.pending_total ?? 0,
    );
    const cfgRow = cfgRes?.results?.[0] as { value_json?: string } | undefined;
    const commentsCfg = parseCommentsConfigJson(cfgRow?.value_json);
    const items = ((result?.results ?? []) as AdminCommentRow[]).map((r) =>
      mapAdminCommentRow(r, commentsCfg),
    );
    const imagesByComment = await loadCommentImagesByCommentIds(
      rawDb,
      items.map((item) => item.id),
      "admin",
    );
    for (const item of items) {
      const imgs = imagesByComment.get(item.id);
      if (imgs?.length) item.images = imgs;
    }
    await hydrateCommentDtos(c.get("pluginHost"), rawDb, {
      scope: "admin",
      entryId: validEntryId ?? undefined,
      items,
    });
    return c.json({ items, total, pendingCount });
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
        patch.created_at = parseIsoDateOrThrow(
          input.createdAt,
          "comments.invalidModerationPayload",
        );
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
      const refine = captureCommentWrites(c.get("writeProvenance"));
      const batchResults = await rawDb.batch(stmts);

      const updatedRow = batchResults[0]?.results?.[0] as TableRow<"comments"> | undefined;
      if (!updatedRow?.id) {
        throw new AppError("NOT_FOUND", 404, "comments.notFound");
      }
      if (input.status === "rejected") {
        await rawDb
          .prepare("DELETE FROM comment_images WHERE comment_id = ?")
          .bind(id)
          .run()
          .catch((err) => {
            if (!isMissingTableError(err)) throw err;
          });
      }

      refine([updatedRow], affectsPublic ? [updatedRow.entry_id] : []);
      const cacheEpoch = affectsPublic
        ? parseCacheEpochFromBatchResult(
            batchResults[1] as D1Result<{ value_json?: string }> | undefined,
          )
        : undefined;
      if (prevStatus === "pending" && updatedRow.status === "approved" && resolveTaskQueue(c.env)) {
        await enqueueApprovedCommentNotifications(
          rawDb,
          c.env,
          [updatedRow.id],
          resolveSiteOrigin(c.env.SITE_ORIGIN, c.req.url),
        );
      }
      if (input.content !== undefined) {
        await syncCommentMediaRefs(emit, rawDb, updatedRow.id, [updatedRow.content]);
      }
      const host = c.get("pluginHost");
      if (host) {
        await host.kernel.events
          .parallel("comment:after-moderate", {
            db: rawDb as unknown as RinD1Database,
            commentId: updatedRow.id,
            entryId: updatedRow.entry_id,
            status: updatedRow.status,
          })
          .catch((err) => {
            console.error("[comments] comment:after-moderate hook error:", err);
          });
      }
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

    const refine = captureCommentWrites(c.get("writeProvenance"));
    let children: D1Result<TableRow<"comments">> | undefined;
    let deleted: D1Result<TableRow<"comments">> | undefined;
    try {
      [, children, deleted] = await rawDb.batch<TableRow<"comments">>([
        rawDb.prepare("DELETE FROM comment_images WHERE comment_id = ?").bind(id),
        rawDb
          .prepare(
            "UPDATE comments SET parent_id = NULL WHERE parent_id = ? RETURNING entry_id, status",
          )
          .bind(id),
        rawDb
          .prepare("DELETE FROM comments WHERE id = ? RETURNING id, entry_id, content, status")
          .bind(id),
      ]);
    } catch (err) {
      if (!isMissingTableError(err)) throw err;
      [children, deleted] = await rawDb.batch<TableRow<"comments">>([
        rawDb
          .prepare(
            "UPDATE comments SET parent_id = NULL WHERE parent_id = ? RETURNING entry_id, status",
          )
          .bind(id),
        rawDb
          .prepare("DELETE FROM comments WHERE id = ? RETURNING id, entry_id, content, status")
          .bind(id),
      ]);
    }
    const deletedRow = deleted?.results[0];
    if (!deletedRow) throw new AppError("NOT_FOUND", 404, "comments.notFound");
    const rows = [deletedRow, ...(children?.results ?? [])];
    const visible = rows.filter((row) => row.status === "approved").map((row) => row.entry_id);
    refine(rows, visible);
    const cacheEpoch = visible.length
      ? parseCacheEpochFromBatchResult(
          await prepareCacheEpochBumpStatement(rawDb, nowIso).all<{ value_json: string }>(),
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
      await syncCommentMediaRefs(emit, rawDb, id, [], "");
    }
    const host = c.get("pluginHost");
    if (host) {
      await host.kernel.events
        .parallel("comment:after-delete", {
          db: rawDb as unknown as RinD1Database,
          commentId: deletedRow.id,
          entryId: deletedRow.entry_id,
        })
        .catch((err) => {
          console.error("[comments] comment:after-delete hook error:", err);
        });
    }
    return c.json({
      ok: true,
      entryId: deletedRow.entry_id,
      ...(cacheEpoch !== undefined ? { cacheEpoch } : {}),
    });
  });

  return app;
}
