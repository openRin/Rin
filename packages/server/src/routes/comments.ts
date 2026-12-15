import {
  type AdminCommentDTO,
  COMMENT_STATUSES,
  type CommentDTO,
  type CommentStatus,
  CreateCommentSchema,
  type InferOutput,
  ModerateCommentSchema,
} from "@openrin/contracts";
import {
  bumpCacheEpoch,
  dispatchWebhook,
  parseCacheEpochFromBatchResult,
  prepareCacheEpochBumpStatement,
  readSetting,
  SETTING_KEYS,
} from "@openrin/core";
import { findOne, insertRow, queryAll, sql, type TableRow } from "@openrin/db";
import type { ServerEnv } from "../env.ts";
import { AppError, validateJson } from "../errors.ts";
import { requirePermission } from "../middleware/auth.ts";
import { requireFeature } from "../middleware/feature.ts";
import { rateLimit } from "../middleware/rate-limit.ts";
import {
  normalizeRegionKey,
  recordAnalyticsEvent,
} from "../plugins/analytics-insights/collector.ts";
import { METRIC } from "../plugins/analytics-insights/constants.ts";
import { Router } from "../router.ts";
import { enqueueOrRunTask, type WaitUntilContext } from "../runtime.ts";
import { verifyTurnstileIfEnabled } from "../turnstile.ts";
import type { StoredCommentsConfig, StoredWebhookConfig } from "./admin-settings.ts";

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

  app.get("/", async (c) => {
    const entryId = Number.parseInt(c.req.query("entryId") ?? "", 10);
    if (!Number.isFinite(entryId) || entryId < 1) {
      throw new AppError("BAD_REQUEST", 400, "comments.validEntryIdRequired");
    }

    interface PublicCommentRow extends TableRow<"comments"> {
      user_display_name: string | null;
      user_avatar: string | null;
    }

    const rows = await queryAll<PublicCommentRow>(
      c.get("db"),
      sql`SELECT c.*, u.display_name AS user_display_name, u.avatar_url AS user_avatar FROM comments c LEFT JOIN users u ON c.user_id = u.id WHERE c.entry_id = ${entryId} AND c.status = 'approved' ORDER BY c.created_at ASC, c.id ASC`,
    );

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

      await verifyTurnstileIfEnabled(
        db,
        input.turnstileToken,
        c.req.header("CF-Connecting-IP") ?? undefined,
        user?.role === "admin",
      );

      const entry = await findOne(db, "entries", { id: input.entryId });
      if (entry?.status !== "published") {
        throw new AppError("NOT_FOUND", 404, "entries.publishedNotFound");
      }

      if (input.parentId !== null && input.parentId !== undefined) {
        const parent = await findOne(db, "comments", {
          id: input.parentId,
          entry_id: input.entryId,
        });
        if (!parent) {
          throw new AppError("BAD_REQUEST", 400, "comments.invalidParent");
        }
      }

      if (!user && !input.guestName.trim()) {
        throw new AppError("VALIDATION_ERROR", 400, "comments.guestNameRequired");
      }

      const commentsCfg = await readSetting<StoredCommentsConfig>(
        db,
        SETTING_KEYS.COMMENTS_CONFIG,
        {
          requireApproval: false,
        },
      );

      const status: CommentStatus =
        commentsCfg.requireApproval && user?.role !== "admin" ? "pending" : "approved";
      const safeWebsite = sanitizeUrl(input.guestWebsite) ?? "";
      const nowIso = new Date().toISOString();

      const row = await insertRow(db, "comments", {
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
      });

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

      const webhookCfg = await readSetting<StoredWebhookConfig>(db, SETTING_KEYS.WEBHOOK_CONFIG, {
        url: "",
        secret: "",
      });
      if (webhookCfg.url) {
        let execCtx: WaitUntilContext | undefined;
        try {
          execCtx = c.executionCtx;
        } catch {
          execCtx = undefined;
        }
        await enqueueOrRunTask(
          c.env,
          execCtx,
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

      if (status === "approved") {
        await bumpCacheEpoch(db);
      }

      const modStates = await readSetting<Record<string, boolean>>(
        db,
        SETTING_KEYS.MODULES_STATES,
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

        let insightCtx: WaitUntilContext | undefined;
        try {
          insightCtx = c.executionCtx;
        } catch {
          insightCtx = undefined;
        }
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

  app.get("/", async (c) => {
    const rawDb = c.get("rawDb");
    const statusParam = c.req.query("status");
    const validStatus = COMMENT_STATUSES.includes(statusParam as CommentStatus)
      ? (statusParam as CommentStatus)
      : null;

    const whereClause = validStatus ? "WHERE c.status = ?" : "";
    const sql =
      "SELECT c.id, c.entry_id, e.slug AS entry_slug, " +
      "COALESCE((SELECT t.title FROM entry_translations t WHERE t.entry_id = c.entry_id ORDER BY t.sort_order ASC, t.id ASC LIMIT 1), e.slug) AS entry_title, " +
      "c.parent_id, c.user_id, u.display_name AS user_display_name, u.avatar_url AS user_avatar, " +
      "c.guest_name, c.guest_email, c.guest_website, c.content, c.status, c.created_at " +
      "FROM comments c " +
      "INNER JOIN entries e ON c.entry_id = e.id " +
      "LEFT JOIN users u ON c.user_id = u.id " +
      `${whereClause} ` +
      "ORDER BY c.created_at DESC, c.id DESC " +
      "LIMIT 200";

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

    const stmt = validStatus ? rawDb.prepare(sql).bind(validStatus) : rawDb.prepare(sql);
    const result = await stmt.all<AdminCommentRow>();

    const items: AdminCommentDTO[] = (result.results ?? []).map((r) => ({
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

    return c.json({ items });
  });

  app.patch(
    "/:id",
    validateJson(ModerateCommentSchema, "comments.invalidModerationPayload"),
    async (c) => {
      const id = Number.parseInt(c.req.param("id"), 10);
      if (!Number.isFinite(id)) {
        throw new AppError("BAD_REQUEST", 400, "comments.invalidId");
      }

      const rawDb = c.get("rawDb");
      const input = c.req.valid<InferOutput<typeof ModerateCommentSchema>>("json");
      const nowIso = new Date().toISOString();

      const batchResults = await rawDb.batch([
        rawDb
          .prepare("UPDATE comments SET status = ?, updated_at = ? WHERE id = ? RETURNING status")
          .bind(input.status, nowIso, id),
        prepareCacheEpochBumpStatement(rawDb, nowIso),
      ]);

      const updatedRow = (batchResults[0]?.results?.[0] as { status?: CommentStatus } | undefined)
        ?.status;
      if (!updatedRow) {
        throw new AppError("NOT_FOUND", 404, "comments.notFound");
      }

      const cacheEpoch = parseCacheEpochFromBatchResult(
        batchResults[1] as D1Result<{ value_json?: string }> | undefined,
      );
      return c.json({ ok: true, status: updatedRow, cacheEpoch });
    },
  );

  app.delete("/:id", async (c) => {
    const id = Number.parseInt(c.req.param("id"), 10);
    if (!Number.isFinite(id)) {
      throw new AppError("BAD_REQUEST", 400, "Invalid comment ID");
    }

    const rawDb = c.get("rawDb");
    const nowIso = new Date().toISOString();

    const batchResults = await rawDb.batch([
      rawDb.prepare("UPDATE comments SET parent_id = NULL WHERE parent_id = ?").bind(id),
      rawDb.prepare("DELETE FROM comments WHERE id = ? RETURNING id").bind(id),
      prepareCacheEpochBumpStatement(rawDb, nowIso),
    ]);

    const deletedRow = batchResults[1]?.results?.[0] as { id?: number } | undefined;
    if (!deletedRow) {
      throw new AppError("NOT_FOUND", 404, "Comment not found");
    }

    const cacheEpoch = parseCacheEpochFromBatchResult(
      batchResults[2] as D1Result<{ value_json?: string }> | undefined,
    );
    return c.json({ ok: true, cacheEpoch });
  });

  return app;
}
