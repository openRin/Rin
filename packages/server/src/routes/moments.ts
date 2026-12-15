import {
  type InferOutput,
  type MomentDTO,
  type MomentTranslationsMap,
  SUPPORTED_LOCALES,
  type SupportedLocale,
  UpsertMomentSchema,
} from "@openrin/contracts";
import { bumpCacheEpoch, fetchMomentsPageFast, hasPermission } from "@openrin/core";
import { deleteRow, findOne, insertRow, updateRow } from "@openrin/db";
import { normalizeLocaleTag } from "@openrin/i18n";
import { renderMarkdownEdgeFallback, sanitizeRenderedHtml } from "@openrin/markdown/edge";
import type { ServerEnv } from "../env.ts";
import { AppError, validateJson } from "../errors.ts";
import { requireAuth } from "../middleware/auth.ts";
import { requireFeature } from "../middleware/feature.ts";
import { Router } from "../router.ts";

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
  const app = new Router<ServerEnv>();
  app.use("*", requireFeature("moments"));

  app.get("/", async (c) => {
    const limit = Math.min(
      50,
      Math.max(1, Number.parseInt(c.req.query("limit") ?? "20", 10) || 20),
    );
    const offset = Math.max(0, Number.parseInt(c.req.query("offset") ?? "0", 10) || 0);
    const locale = (normalizeLocaleTag(c.req.query("locale")) ?? undefined) as
      | SupportedLocale
      | undefined;
    const { localizeMoments } = await fetchMomentsPageFast(c.get("db"), { limit, offset });
    return c.json(localizeMoments(locale));
  });

  app.post(
    "/",
    requireAuth,
    validateJson(UpsertMomentSchema, "moments.invalidPayload"),
    async (c) => {
      const user = c.get("user")!;
      if (
        !hasPermission(user.role, "moments:manage:any") &&
        !hasPermission(user.role, "moments:manage:own")
      ) {
        throw new AppError("FORBIDDEN", 403, "moments.missingCreatePermission");
      }

      const db = c.get("db");
      const input = c.req.valid<InferOutput<typeof UpsertMomentSchema>>("json");
      const renderedHtml = compileMomentHtml(input.contentMd, input.renderedHtml);
      const safeMedia = sanitizeMediaUrls(input.media);
      const safeTranslations = sanitizeMomentTranslations(input.translations);
      const nowIso = new Date().toISOString();

      const row = await insertRow(db, "moments", {
        author_id: user.id,
        content_md: input.contentMd,
        rendered_html: renderedHtml,
        media_json: JSON.stringify(safeMedia),
        translations_json: JSON.stringify(safeTranslations),
        created_at: nowIso,
        updated_at: nowIso,
      });

      const cacheEpoch = await bumpCacheEpoch(db);
      const moment: MomentDTO = {
        id: row.id,
        authorId: row.author_id,
        authorName: user.displayName,
        authorAvatar: user.avatarUrl,
        contentMd: row.content_md,
        renderedHtml: row.rendered_html,
        media: safeMedia,
        translations: safeTranslations,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      };
      return c.json({ moment, cacheEpoch }, 201);
    },
  );

  app.patch(
    "/:id",
    requireAuth,
    validateJson(UpsertMomentSchema, "moments.invalidPayload"),
    async (c) => {
      const user = c.get("user")!;
      const id = Number.parseInt(c.req.param("id"), 10);
      if (!Number.isFinite(id)) {
        throw new AppError("BAD_REQUEST", 400, "moments.invalidId");
      }

      const db = c.get("db");
      const existing = await findOne(db, "moments", { id });
      if (!existing) {
        throw new AppError("NOT_FOUND", 404, "moments.notFound");
      }
      if (
        !hasPermission(user.role, "moments:manage:any") &&
        !hasPermission(user.role, "moments:manage:own", {
          isOwner: existing.author_id === user.id,
        })
      ) {
        throw new AppError("FORBIDDEN", 403, "moments.notOwner");
      }

      const input = c.req.valid<InferOutput<typeof UpsertMomentSchema>>("json");
      const renderedHtml = compileMomentHtml(input.contentMd, input.renderedHtml);
      const safeMedia = sanitizeMediaUrls(input.media);
      const safeTranslations = sanitizeMomentTranslations(input.translations);
      const nowIso = new Date().toISOString();

      await updateRow(
        db,
        "moments",
        {
          content_md: input.contentMd,
          rendered_html: renderedHtml,
          media_json: JSON.stringify(safeMedia),
          translations_json: JSON.stringify(safeTranslations),
          updated_at: nowIso,
        },
        { id },
      );

      const cacheEpoch = await bumpCacheEpoch(db);
      return c.json({ ok: true, cacheEpoch });
    },
  );

  app.delete("/:id", requireAuth, async (c) => {
    const user = c.get("user")!;
    const id = Number.parseInt(c.req.param("id"), 10);
    if (!Number.isFinite(id)) {
      throw new AppError("BAD_REQUEST", 400, "moments.invalidId");
    }

    const db = c.get("db");
    const existing = await findOne(db, "moments", { id });
    if (!existing) {
      throw new AppError("NOT_FOUND", 404, "moments.notFound");
    }
    if (
      !hasPermission(user.role, "moments:manage:any") &&
      !hasPermission(user.role, "moments:manage:own", {
        isOwner: existing.author_id === user.id,
      })
    ) {
      throw new AppError("FORBIDDEN", 403, "moments.notOwner");
    }

    await deleteRow(db, "moments", { id });
    const cacheEpoch = await bumpCacheEpoch(db);
    return c.json({ ok: true, cacheEpoch });
  });

  return app;
}
