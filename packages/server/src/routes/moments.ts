import { vValidator } from "@hono/valibot-validator";
import {
  type MomentDTO,
  type MomentTranslationsMap,
  SUPPORTED_LOCALES,
  type SupportedLocale,
  UpsertMomentSchema,
} from "@rin/contracts";
import { bumpCacheEpoch, DirectDataProvider, hasPermission } from "@rin/core";
import { moments } from "@rin/db";
import { normalizeLocaleTag } from "@rin/i18n";
import { renderMarkdownEdgeFallback, sanitizeRenderedHtml } from "@rin/markdown/edge";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import type { ServerEnv } from "../env.ts";
import { AppError, errorPayload } from "../errors.ts";
import { requireAuth } from "../middleware/auth.ts";
import { requireFeature } from "../middleware/feature.ts";

function compileMomentHtml(contentMd: string, suppliedHtml?: string): string {
  if (suppliedHtml && suppliedHtml.trim().length > 0) {
    return sanitizeRenderedHtml(suppliedHtml);
  }
  return renderMarkdownEdgeFallback(contentMd).renderedHtml;
}

function sanitizeMediaUrls(media: readonly string[]): string[] {
  const safe: string[] = [];
  for (const raw of media) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith("/blob/") || /^https?:\/\//i.test(trimmed)) {
      safe.push(trimmed);
    }
  }
  return safe;
}

function sanitizeMomentTranslations(
  raw: Record<string, { contentMd: string; renderedHtml?: string }> | undefined,
): MomentTranslationsMap {
  const clean: MomentTranslationsMap = {};
  if (!raw) return clean;

  for (const [key, value] of Object.entries(raw)) {
    const locale = normalizeLocaleTag(key);
    if (!locale || !SUPPORTED_LOCALES.includes(locale as SupportedLocale)) {
      continue;
    }
    const contentMd = value.contentMd.trim();
    if (!contentMd) {
      continue;
    }
    clean[locale] = {
      contentMd,
      renderedHtml: compileMomentHtml(contentMd, value.renderedHtml),
    };
  }
  return clean;
}

export function createMomentsRoutes() {
  const app = new Hono<ServerEnv>();
  app.use("*", requireFeature("moments"));

  app.get("/", async (c) => {
    const provider = new DirectDataProvider(c.get("db"));
    const limit = Math.min(
      50,
      Math.max(1, Number.parseInt(c.req.query("limit") ?? "20", 10) || 20),
    );
    const offset = Math.max(0, Number.parseInt(c.req.query("offset") ?? "0", 10) || 0);
    const locale = normalizeLocaleTag(c.req.query("locale")) ?? undefined;
    const result = await provider.listMoments(limit, offset, locale);
    return c.json(result);
  });

  app.post(
    "/",
    requireAuth,
    vValidator("json", UpsertMomentSchema, (result, c) => {
      if (!result.success) {
        return c.json(
          errorPayload("VALIDATION_ERROR", "Invalid moment payload", result.issues),
          400,
        );
      }
    }),
    async (c) => {
      const user = c.get("user")!;
      if (
        !hasPermission(user.role, "moments:manage:any") &&
        !hasPermission(user.role, "moments:manage:own")
      ) {
        throw new AppError("FORBIDDEN", 403, "Insufficient permissions to create moments");
      }

      const db = c.get("db");
      const input = c.req.valid("json");
      const renderedHtml = compileMomentHtml(input.contentMd, input.renderedHtml);
      const safeMedia = sanitizeMediaUrls(input.media);
      const safeTranslations = sanitizeMomentTranslations(input.translations);
      const nowIso = new Date().toISOString();

      const inserted = await db
        .insert(moments)
        .values({
          authorId: user.id,
          contentMd: input.contentMd,
          renderedHtml,
          mediaJson: JSON.stringify(safeMedia),
          translationsJson: JSON.stringify(safeTranslations),
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .returning();

      const row = inserted[0];
      if (!row) {
        throw new AppError("INTERNAL_ERROR", 500, "Failed to create moment");
      }

      const cacheEpoch = await bumpCacheEpoch(db);
      const moment: MomentDTO = {
        id: row.id,
        authorId: row.authorId,
        authorName: user.displayName,
        authorAvatar: user.avatarUrl,
        contentMd: row.contentMd,
        renderedHtml: row.renderedHtml,
        media: safeMedia,
        translations: safeTranslations,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      };
      return c.json({ moment, cacheEpoch }, 201);
    },
  );

  app.patch(
    "/:id",
    requireAuth,
    vValidator("json", UpsertMomentSchema, (result, c) => {
      if (!result.success) {
        return c.json(
          errorPayload("VALIDATION_ERROR", "Invalid moment payload", result.issues),
          400,
        );
      }
    }),
    async (c) => {
      const user = c.get("user")!;
      const id = Number.parseInt(c.req.param("id"), 10);
      if (!Number.isFinite(id)) {
        throw new AppError("BAD_REQUEST", 400, "Invalid moment ID");
      }

      const db = c.get("db");
      const existing = (await db.select().from(moments).where(eq(moments.id, id)).limit(1))[0];
      if (!existing) {
        throw new AppError("NOT_FOUND", 404, "Moment not found");
      }
      if (
        !hasPermission(user.role, "moments:manage:any") &&
        !hasPermission(user.role, "moments:manage:own", {
          isOwner: existing.authorId === user.id,
        })
      ) {
        throw new AppError("FORBIDDEN", 403, "You do not own this moment");
      }

      const input = c.req.valid("json");
      const renderedHtml = compileMomentHtml(input.contentMd, input.renderedHtml);
      const safeMedia = sanitizeMediaUrls(input.media);
      const safeTranslations = sanitizeMomentTranslations(input.translations);
      const nowIso = new Date().toISOString();

      await db
        .update(moments)
        .set({
          contentMd: input.contentMd,
          renderedHtml,
          mediaJson: JSON.stringify(safeMedia),
          translationsJson: JSON.stringify(safeTranslations),
          updatedAt: nowIso,
        })
        .where(eq(moments.id, id));

      const cacheEpoch = await bumpCacheEpoch(db);
      return c.json({ ok: true, cacheEpoch });
    },
  );

  app.delete("/:id", requireAuth, async (c) => {
    const user = c.get("user")!;
    const id = Number.parseInt(c.req.param("id"), 10);
    if (!Number.isFinite(id)) {
      throw new AppError("BAD_REQUEST", 400, "Invalid moment ID");
    }

    const db = c.get("db");
    const existing = (await db.select().from(moments).where(eq(moments.id, id)).limit(1))[0];
    if (!existing) {
      throw new AppError("NOT_FOUND", 404, "Moment not found");
    }
    if (
      !hasPermission(user.role, "moments:manage:any") &&
      !hasPermission(user.role, "moments:manage:own", {
        isOwner: existing.authorId === user.id,
      })
    ) {
      throw new AppError("FORBIDDEN", 403, "You do not own this moment");
    }

    await db.delete(moments).where(eq(moments.id, id));
    const cacheEpoch = await bumpCacheEpoch(db);
    return c.json({ ok: true, cacheEpoch });
  });

  return app;
}
