import { vValidator } from "@hono/valibot-validator";
import {
  type AdminCommentDTO,
  COMMENT_STATUSES,
  type CommentDTO,
  type CommentStatus,
  CreateCommentSchema,
  ModerateCommentSchema,
} from "@rin/contracts";
import { bumpCacheEpoch, dispatchWebhook, readSetting, SETTING_KEYS } from "@rin/core";
import { comments, entries, entryTranslations, users } from "@rin/db";
import { and, asc, desc, eq } from "drizzle-orm";
import { Hono } from "hono";
import type { ServerEnv } from "../env.ts";
import { AppError, errorPayload } from "../errors.ts";
import { requirePermission } from "../middleware/auth.ts";
import { requireFeature } from "../middleware/feature.ts";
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
  const app = new Hono<ServerEnv>();
  app.use("*", requireFeature("comments"));

  app.get("/", async (c) => {
    const entryId = Number.parseInt(c.req.query("entryId") ?? "", 10);
    if (!Number.isFinite(entryId) || entryId < 1) {
      throw new AppError("BAD_REQUEST", 400, "Valid entryId is required");
    }

    const db = c.get("db");
    const rows = await db
      .select({
        comment: comments,
        userDisplayName: users.displayName,
        userAvatar: users.avatarUrl,
      })
      .from(comments)
      .leftJoin(users, eq(comments.userId, users.id))
      .where(and(eq(comments.entryId, entryId), eq(comments.status, "approved")))
      .orderBy(asc(comments.createdAt), asc(comments.id));

    const items: CommentDTO[] = rows.map((r) => ({
      id: r.comment.id,
      entryId: r.comment.entryId,
      parentId: r.comment.parentId,
      authorName: r.userDisplayName ?? (r.comment.guestName || "Guest"),
      authorAvatar: r.userAvatar ?? null,
      authorWebsite: r.comment.guestWebsite || null,
      isRegisteredUser: Boolean(r.comment.userId),
      content: r.comment.content,
      status: r.comment.status,
      createdAt: r.comment.createdAt,
    }));

    return c.json({ items });
  });

  app.post(
    "/",
    vValidator("json", CreateCommentSchema, (result, c) => {
      if (!result.success) {
        return c.json(
          errorPayload("VALIDATION_ERROR", "Invalid comment payload", result.issues),
          400,
        );
      }
    }),
    async (c) => {
      const db = c.get("db");
      const input = c.req.valid("json");
      const user = c.get("user");

      await verifyTurnstileIfEnabled(
        db,
        input.turnstileToken,
        c.req.header("CF-Connecting-IP") ?? undefined,
        user?.role === "admin",
      );

      const entryRows = await db
        .select({ id: entries.id, slug: entries.slug, status: entries.status })
        .from(entries)
        .where(eq(entries.id, input.entryId))
        .limit(1);
      const entry = entryRows[0];
      if (entry?.status !== "published") {
        throw new AppError("NOT_FOUND", 404, "Published entry not found");
      }

      if (input.parentId !== null && input.parentId !== undefined) {
        const parentRows = await db
          .select({ id: comments.id, entryId: comments.entryId })
          .from(comments)
          .where(and(eq(comments.id, input.parentId), eq(comments.entryId, input.entryId)))
          .limit(1);
        if (!parentRows[0]) {
          throw new AppError("BAD_REQUEST", 400, "Invalid parent comment");
        }
      }

      if (!user && !input.guestName.trim()) {
        throw new AppError("VALIDATION_ERROR", 400, "Guest name is required");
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

      const inserted = await db
        .insert(comments)
        .values({
          entryId: input.entryId,
          userId: user ? user.id : null,
          parentId: input.parentId ?? null,
          guestName: user ? user.displayName : input.guestName.trim(),
          guestEmail: user ? (user.email ?? "") : input.guestEmail.trim(),
          guestWebsite: safeWebsite,
          content: input.content.trim(),
          status,
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .returning();

      const row = inserted[0];
      if (!row) {
        throw new AppError("INTERNAL_ERROR", 500, "Failed to save comment");
      }

      const dto: CommentDTO = {
        id: row.id,
        entryId: row.entryId,
        parentId: row.parentId,
        authorName: user ? user.displayName : row.guestName,
        authorAvatar: user?.avatarUrl ?? null,
        authorWebsite: row.guestWebsite || null,
        isRegisteredUser: Boolean(user),
        content: row.content,
        status: row.status,
        createdAt: row.createdAt,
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

      return c.json({ comment: dto }, 201);
    },
  );

  return app;
}

export function createAdminCommentsRoutes() {
  const app = new Hono<ServerEnv>();
  app.use("*", requirePermission("comments:moderate"));
  app.use("*", requireFeature("comments"));

  app.get("/", async (c) => {
    const db = c.get("db");
    const statusParam = c.req.query("status");
    const validStatus = COMMENT_STATUSES.includes(statusParam as CommentStatus)
      ? (statusParam as CommentStatus)
      : null;

    const rows = await db
      .select({
        comment: comments,
        userDisplayName: users.displayName,
        userAvatar: users.avatarUrl,
        entrySlug: entries.slug,
      })
      .from(comments)
      .innerJoin(entries, eq(comments.entryId, entries.id))
      .leftJoin(users, eq(comments.userId, users.id))
      .where(validStatus ? eq(comments.status, validStatus) : undefined)
      .orderBy(desc(comments.createdAt), desc(comments.id))
      .limit(200);

    const translationRows = await db
      .select({
        entryId: entryTranslations.entryId,
        title: entryTranslations.title,
      })
      .from(entryTranslations)
      .orderBy(asc(entryTranslations.sortOrder), asc(entryTranslations.id));
    const titleByEntry = new Map<number, string>();
    for (const tr of translationRows) {
      if (!titleByEntry.has(tr.entryId)) {
        titleByEntry.set(tr.entryId, tr.title);
      }
    }

    const items: AdminCommentDTO[] = rows.map((r) => ({
      id: r.comment.id,
      entryId: r.comment.entryId,
      entrySlug: r.entrySlug,
      entryTitle: titleByEntry.get(r.comment.entryId) ?? r.entrySlug,
      parentId: r.comment.parentId,
      authorName: r.userDisplayName ?? (r.comment.guestName || "Guest"),
      authorAvatar: r.userAvatar ?? null,
      authorWebsite: r.comment.guestWebsite || null,
      guestEmail: r.comment.guestEmail,
      isRegisteredUser: Boolean(r.comment.userId),
      content: r.comment.content,
      status: r.comment.status,
      createdAt: r.comment.createdAt,
    }));

    return c.json({ items });
  });

  app.patch(
    "/:id",
    vValidator("json", ModerateCommentSchema, (result, c) => {
      if (!result.success) {
        return c.json(
          errorPayload("VALIDATION_ERROR", "Invalid moderation payload", result.issues),
          400,
        );
      }
    }),
    async (c) => {
      const id = Number.parseInt(c.req.param("id"), 10);
      if (!Number.isFinite(id)) {
        throw new AppError("BAD_REQUEST", 400, "Invalid comment ID");
      }

      const db = c.get("db");
      const input = c.req.valid("json");
      const updated = await db
        .update(comments)
        .set({ status: input.status, updatedAt: new Date().toISOString() })
        .where(eq(comments.id, id))
        .returning();

      if (!updated[0]) {
        throw new AppError("NOT_FOUND", 404, "Comment not found");
      }

      const cacheEpoch = await bumpCacheEpoch(db);
      return c.json({ ok: true, status: updated[0].status, cacheEpoch });
    },
  );

  app.delete("/:id", async (c) => {
    const id = Number.parseInt(c.req.param("id"), 10);
    if (!Number.isFinite(id)) {
      throw new AppError("BAD_REQUEST", 400, "Invalid comment ID");
    }

    const db = c.get("db");
    await db.update(comments).set({ parentId: null }).where(eq(comments.parentId, id));
    const deleted = await db.delete(comments).where(eq(comments.id, id)).returning();
    if (!deleted[0]) {
      throw new AppError("NOT_FOUND", 404, "Comment not found");
    }

    const cacheEpoch = await bumpCacheEpoch(db);
    return c.json({ ok: true, cacheEpoch });
  });

  return app;
}
