import {
  AdminCreateCommentSchema,
  type BatchCommentsResponse,
  BatchCommentsSchema,
  type CommentDTO,
  type CommentStatus,
} from "@openrin/blog-core/contracts";
import type { InferOutput } from "@openrin/contracts";
import type { Router } from "@openrin/contracts/router";
import { parseCacheEpochFromBatchResult, prepareCacheEpochBumpStatement } from "@openrin/core";
import { batchStatements, chunkArray, prepInsert, type TableRow } from "@openrin/db";
import type { PluginRuntimeContext } from "@openrin/plugin-kernel/server";
import type { ServerEnv } from "@openrin/server";
import { resolveTaskQueue } from "@openrin/server/bindings";
import { resourceCacheScope, setCacheScope } from "@openrin/server/cache-scope";
import { AppError, validateJson } from "@openrin/server/errors";
import { enqueueApprovedCommentNotifications } from "./comment-notifications.ts";
import { sanitizeUrl } from "./mappers.ts";

export function registerAdminCommentWriteRoutes(
  app: Router<ServerEnv>,
  emit?: PluginRuntimeContext["emit"],
): void {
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
      const previouslyPendingIds: number[] = [];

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
              `DELETE FROM comments WHERE id IN (${chunk.map(() => "?").join(", ")}) RETURNING id, entry_id`,
            )
            .bind(...chunk),
        );
        batchResults = await rawDb.batch([...detachStmts, ...deleteStmts, epochStmt]);
        resultOffset = detachStmts.length;
      } else {
        const targetStatus: CommentStatus = input.action === "approve" ? "approved" : "rejected";
        const checkPending = input.action === "approve" && Boolean(resolveTaskQueue(c.env));
        const pendingSelectStmts = checkPending
          ? chunks.map((chunk) =>
              rawDb
                .prepare(
                  `SELECT id FROM comments WHERE status = 'pending' AND id IN (${chunk.map(() => "?").join(", ")})`,
                )
                .bind(...chunk),
            )
          : [];
        const updateStmts = chunks.map((chunk) =>
          rawDb
            .prepare(
              `UPDATE comments SET status = ?, updated_at = ? WHERE id IN (${chunk.map(() => "?").join(", ")}) RETURNING id, entry_id`,
            )
            .bind(targetStatus, nowIso, ...chunk),
        );
        batchResults = await rawDb.batch([...pendingSelectStmts, ...updateStmts, epochStmt]);
        resultOffset = pendingSelectStmts.length;
        for (let i = 0; i < pendingSelectStmts.length; i += 1) {
          for (const row of (batchResults[i]?.results ?? []) as Array<{ id?: number }>) {
            if (typeof row.id === "number") previouslyPendingIds.push(row.id);
          }
        }
      }

      const affectedIds: number[] = [];
      const affectedEntryIdSet = new Set<number>();
      for (let i = resultOffset; i < resultOffset + chunks.length; i += 1) {
        for (const row of (batchResults[i]?.results ?? []) as Array<{
          id?: number;
          entry_id?: number;
        }>) {
          if (typeof row.id === "number") affectedIds.push(row.id);
          if (typeof row.entry_id === "number" && row.entry_id > 0) {
            affectedEntryIdSet.add(row.entry_id);
          }
        }
      }
      const affectedEntryIds = [...affectedEntryIdSet];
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
      if (previouslyPendingIds.length > 0) {
        const siteOrigin = c.env.SITE_ORIGIN?.trim() || new URL(c.req.url).origin;
        await enqueueApprovedCommentNotifications(rawDb, c.env, previouslyPendingIds, siteOrigin);
      }

      setCacheScope(c, resourceCacheScope("comment", affectedEntryIds));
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

    if (inserted.status === "approved" && inserted.parent_id !== null && resolveTaskQueue(c.env)) {
      const siteOrigin = c.env.SITE_ORIGIN?.trim() || new URL(c.req.url).origin;
      await enqueueApprovedCommentNotifications(rawDb, c.env, [inserted.id], siteOrigin, {
        sendApprovalNotice: false,
        sendReplyNotice: true,
        actorUserId: inserted.user_id ?? user.id,
        actorEmail: inserted.guest_email || user.email || "",
        skipParentAdmin: false,
        dedupeAgainstAdminChannel: false,
      });
    }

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
    setCacheScope(
      c,
      inserted.status === "approved" ? resourceCacheScope("comment", inserted.entry_id) : "none",
    );
    return c.json({ comment: dto, cacheEpoch }, 201);
  });
}
