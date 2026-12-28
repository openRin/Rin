import { buildEventRequestContext, sanitizeCommentMetaItems } from "@openrin/blog-core";
import {
  AdminCreateCommentSchema,
  type BatchCommentsResponse,
  BatchCommentsSchema,
  BLOG_SETTING_KEYS,
  type CommentStatus,
} from "@openrin/blog-core/contracts";
import type { InferOutput, RinD1Database } from "@openrin/contracts";
import type { Router } from "@openrin/contracts/router";
import {
  isMissingTableError,
  parseCacheEpochFromBatchResult,
  prepareCacheEpochBumpStatement,
} from "@openrin/core";
import { batchStatements, chunkArray } from "@openrin/db";
import type { PluginRuntimeContext } from "@openrin/plugin-kernel/server";
import type { ServerEnv } from "@openrin/server";
import { resolveTaskQueue } from "@openrin/server/bindings";
import { AppError, validateJson } from "@openrin/server/errors";
import { captureCommentWrites } from "../provenance.ts";
import { enqueueApprovedCommentNotifications } from "./comment-notifications.ts";
import {
  buildCreatedCommentDto,
  inPlaceholders,
  insertCommentRow,
  parseIsoDateOrThrow,
  resolveSiteOrigin,
} from "./comment-write-helpers.ts";
import { resolveCommentAvatar } from "./gravatar.ts";
import { sanitizeUrl } from "./mappers.ts";
import { parseCommentsConfigJson } from "./settings.ts";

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

      const refine = captureCommentWrites(c.get("writeProvenance"));
      let batchResults: D1Result[];
      let resultOffset = 0;
      const previouslyPendingIds: number[] = [];
      const prevStatusById = new Map<number, string>();

      if (input.action === "delete") {
        const imgDeleteStmts = chunks.map((chunk) =>
          rawDb
            .prepare(
              `DELETE FROM comment_images WHERE comment_id IN (${inPlaceholders(chunk.length)})`,
            )
            .bind(...chunk),
        );
        const detachStmts = chunks.map((chunk) =>
          rawDb
            .prepare(
              `UPDATE comments SET parent_id = NULL WHERE parent_id IN (${inPlaceholders(chunk.length)}) RETURNING entry_id, status`,
            )
            .bind(...chunk),
        );
        const deleteStmts = chunks.map((chunk) =>
          rawDb
            .prepare(
              `DELETE FROM comments WHERE id IN (${inPlaceholders(chunk.length)}) RETURNING id, entry_id, status`,
            )
            .bind(...chunk),
        );
        try {
          const withImgs = await rawDb.batch([...imgDeleteStmts, ...detachStmts, ...deleteStmts]);
          batchResults = withImgs.slice(imgDeleteStmts.length);
        } catch (err) {
          if (!isMissingTableError(err)) throw err;
          batchResults = await rawDb.batch([...detachStmts, ...deleteStmts]);
        }
        resultOffset = detachStmts.length;
      } else {
        const targetStatus: CommentStatus = input.action === "approve" ? "approved" : "rejected";
        const checkPending = input.action === "approve" && Boolean(resolveTaskQueue(c.env));
        const imgDeleteStmts =
          targetStatus === "rejected"
            ? chunks.map((chunk) =>
                rawDb
                  .prepare(
                    `DELETE FROM comment_images WHERE comment_id IN (${inPlaceholders(chunk.length)})`,
                  )
                  .bind(...chunk),
              )
            : [];
        const preSelectStmts = chunks.map((chunk) =>
          rawDb
            .prepare(
              `SELECT id, status FROM comments WHERE id IN (${inPlaceholders(chunk.length)})`,
            )
            .bind(...chunk),
        );
        const updateStmts = chunks.map((chunk) =>
          rawDb
            .prepare(
              `UPDATE comments SET status = ?, updated_at = ? WHERE id IN (${inPlaceholders(chunk.length)}) RETURNING id, entry_id`,
            )
            .bind(targetStatus, nowIso, ...chunk),
        );
        try {
          const withImgs = await rawDb.batch([
            ...imgDeleteStmts,
            ...preSelectStmts,
            ...updateStmts,
          ]);
          batchResults = withImgs.slice(imgDeleteStmts.length);
        } catch (err) {
          if (!isMissingTableError(err)) throw err;
          batchResults = await rawDb.batch([...preSelectStmts, ...updateStmts]);
        }
        resultOffset = preSelectStmts.length;
        for (let i = 0; i < preSelectStmts.length; i += 1) {
          for (const row of (batchResults[i]?.results ?? []) as Array<{
            id?: number;
            status?: string;
          }>) {
            if (typeof row.id === "number" && typeof row.status === "string") {
              prevStatusById.set(row.id, row.status);
              if (checkPending && row.status === "pending") {
                previouslyPendingIds.push(row.id);
              }
            }
          }
        }
      }

      const affectedIds: number[] = [];
      const publicAffectedEntryIdSet = new Set<number>();
      const tracedRows: { entry_id?: number }[] = [];
      for (
        let i = input.action === "delete" ? 0 : resultOffset;
        i < resultOffset + chunks.length;
        i += 1
      ) {
        for (const row of (batchResults[i]?.results ?? []) as Array<{
          id?: number;
          entry_id?: number;
          status?: string;
        }>) {
          tracedRows.push(row);
          if (typeof row.id === "number") affectedIds.push(row.id);
          const changedPublic =
            input.action === "delete"
              ? row.status === "approved"
              : input.action === "approve"
                ? typeof row.id === "number" && prevStatusById.get(row.id) !== "approved"
                : typeof row.id === "number" && prevStatusById.get(row.id) === "approved";
          if (changedPublic && typeof row.entry_id === "number" && row.entry_id > 0) {
            publicAffectedEntryIdSet.add(row.entry_id);
          }
        }
      }
      const publicAffectedEntryIds = [...publicAffectedEntryIdSet];
      refine(tracedRows, publicAffectedEntryIds);
      if (input.action === "delete" && affectedIds.length > 0) {
        try {
          await batchStatements(
            rawDb,
            chunkArray(affectedIds, 80).map((chunk) =>
              rawDb
                .prepare(
                  `DELETE FROM media_references WHERE ref_kind = 'comment' AND ref_id IN (${inPlaceholders(chunk.length)})`,
                )
                .bind(...chunk),
            ),
          );
        } catch (err) {
          if (!String(err).includes("no such table")) throw err;
        }
      }
      let cacheEpoch = 0;
      if (publicAffectedEntryIds.length > 0) {
        const epochResult = (await prepareCacheEpochBumpStatement(
          rawDb,
          nowIso,
        ).all()) as D1Result<{
          value_json?: string;
        }>;
        cacheEpoch = parseCacheEpochFromBatchResult(epochResult);
      }
      if (previouslyPendingIds.length > 0) {
        const siteOrigin = resolveSiteOrigin(c.env.SITE_ORIGIN, c.req.url);
        await enqueueApprovedCommentNotifications(rawDb, c.env, previouslyPendingIds, siteOrigin);
      }
      const host = c.get("pluginHost");
      if (host && affectedIds.length > 0) {
        await host.kernel.events
          .parallel("comment:after-batch", {
            db: rawDb as unknown as RinD1Database,
            env: c.env as unknown as Record<string, unknown>,
            commentIds: affectedIds,
            action: input.action,
          })
          .catch((err) => {
            console.error("[comments] comment:after-batch hook error:", err);
          });
      }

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

    const nowIso = new Date().toISOString();
    const createdAtIso = input.createdAt
      ? parseIsoDateOrThrow(input.createdAt, "comments.invalidPayload")
      : nowIso;

    const lookupStmts: D1PreparedStatement[] = [
      rawDb.prepare("SELECT id, slug FROM entries WHERE id = ? LIMIT 1").bind(input.entryId),
      rawDb
        .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
        .bind(BLOG_SETTING_KEYS.COMMENTS_CONFIG),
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
    const cfgRow = lookupRes[1]?.results?.[0] as { value_json?: string } | undefined;
    const commentsCfg = parseCommentsConfigJson(cfgRow?.value_json);
    if (input.parentId !== null) {
      const parentRow = lookupRes[2]?.results?.[0] as
        | { id?: number; entry_id?: number }
        | undefined;
      if (!parentRow?.id || parentRow.entry_id !== input.entryId) {
        throw new AppError("VALIDATION_ERROR", 400, "comments.invalidParent");
      }
    }

    const resolvedGuestName =
      input.guestName || (input.userId ? "" : user.displayName || user.username || "Admin");
    const refine = captureCommentWrites(c.get("writeProvenance"));
    const { inserted, cacheEpoch } = await insertCommentRow({
      db: rawDb,
      rawDb,
      emit,
      bumpEpoch: input.status === "approved",
      row: {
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
    });

    refine([inserted], inserted.status === "approved" ? [input.entryId] : []);
    if (inserted.status === "approved" && inserted.parent_id !== null && resolveTaskQueue(c.env)) {
      const siteOrigin = resolveSiteOrigin(c.env.SITE_ORIGIN, c.req.url);
      await enqueueApprovedCommentNotifications(rawDb, c.env, [inserted.id], siteOrigin, {
        sendApprovalNotice: false,
        sendReplyNotice: true,
        actorUserId: inserted.user_id ?? user.id,
        actorEmail: inserted.guest_email || user.email || "",
        skipParentAdmin: false,
        dedupeAgainstAdminChannel: false,
      });
    }

    const dto = buildCreatedCommentDto(
      inserted,
      inserted.guest_name || user.displayName || "Guest",
      resolveCommentAvatar(
        inserted.user_id === user.id ? user.avatarUrl : null,
        inserted.guest_email,
        commentsCfg,
      ),
      Boolean(inserted.user_id),
    );
    const reqCtx = buildEventRequestContext(c.req.raw);
    const host = c.get("pluginHost");
    if (host) {
      const rawCountry = (reqCtx.cf?.country ?? "").trim().toUpperCase();
      await host.kernel.events
        .parallel("comment:after-create", {
          db: rawDb as unknown as RinD1Database,
          env: c.env as unknown as Record<string, unknown>,
          commentId: dto.id,
          entryId: input.entryId,
          status: dto.status,
          authorName: dto.authorName || "Admin",
          ip: reqCtx.ip,
          region: /^[A-Z]{2}$/.test(rawCountry) ? rawCountry : "unknown",
          referer: reqCtx.headers.referer ?? "",
          siteOrigin: resolveSiteOrigin(c.env.SITE_ORIGIN, c.req.url),
          request: reqCtx,
          comment: dto,
          source: "admin",
        })
        .catch((err) => {
          console.error("[comments] comment:after-create hook error:", err);
        });
    }
    if (dto.meta !== undefined) {
      const cleanedMeta = sanitizeCommentMetaItems(dto.meta);
      if (cleanedMeta.length > 0) dto.meta = cleanedMeta;
      else delete dto.meta;
    }
    return c.json({ comment: dto, cacheEpoch }, 201);
  });
}
