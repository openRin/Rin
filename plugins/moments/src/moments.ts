import {
  type BatchMomentsResponse,
  BatchMomentsSchema,
  type InferOutput,
  type MomentDTO,
  type MomentTranslationsMap,
  type SupportedLocale,
  UpsertMomentSchema,
} from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import {
  hasPermission,
  parseCacheEpochFromBatchResult,
  prepareCacheEpochBumpStatement,
  safeJson,
} from "@openrin/core";
import {
  chunkArray,
  findOne,
  prepDelete,
  prepInsert,
  prepUpdate,
  type TableRow,
} from "@openrin/db";
import { normalizeLocaleTag } from "@openrin/i18n/routing";
import { renderMarkdownEdgeFallback, sanitizeRenderedHtml } from "@openrin/markdown/edge";
import type { PluginRuntimeContext } from "@openrin/plugin-kernel/server";
import type { ServerEnv } from "@openrin/server";
import { requireAuth } from "@openrin/server/auth";
import { cacheScopeMiddleware } from "@openrin/server/cache-scope";
import { AppError, validateJson } from "@openrin/server/errors";
import { parseIdParam, parsePagination } from "@openrin/server/utils";
import { fetchMomentsPageFast } from "./fast-reader.ts";

async function compileMomentHtml(contentMd: string, suppliedHtml?: string): Promise<string> {
  if (suppliedHtml && suppliedHtml.trim().length > 0) {
    return sanitizeRenderedHtml(suppliedHtml);
  }
  return (await renderMarkdownEdgeFallback(contentMd)).renderedHtml;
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

async function sanitizeMomentTranslations(
  raw: Record<string, { contentMd: string; renderedHtml?: string }> | undefined,
): Promise<MomentTranslationsMap> {
  const clean: MomentTranslationsMap = {};
  if (!raw) return clean;

  for (const [key, value] of Object.entries(raw)) {
    const locale = normalizeLocaleTag(key);
    if (!locale) {
      continue;
    }
    const contentMd = value.contentMd.trim();
    if (!contentMd) {
      continue;
    }
    clean[locale] = {
      contentMd,
      renderedHtml: await compileMomentHtml(contentMd, value.renderedHtml),
    };
  }
  return clean;
}

export function createMomentsRoutes(emit?: PluginRuntimeContext["emit"]) {
  const app = new Router<ServerEnv>();
  app.use("*", cacheScopeMiddleware("moments"));

  app.get("/", async (c) => {
    const { limit, offset } = parsePagination(c, { defaultLimit: 20, maxLimit: 50 });
    const locale = (normalizeLocaleTag(c.req.query("locale")) ?? undefined) as
      | SupportedLocale
      | undefined;
    const { localizeMoments } = await fetchMomentsPageFast(c.get("db"), { limit, offset });
    return c.json(localizeMoments(locale));
  });

  app.get("/:id", async (c) => {
    const id = parseIdParam(c, "id", "moments.invalidId");
    const row = await c
      .get("rawDb")
      .prepare(
        "SELECT m.id, m.author_id, m.content_md, m.rendered_html, m.media_json, m.translations_json, m.created_at, m.updated_at, u.display_name, u.avatar_url FROM moments m INNER JOIN users u ON m.author_id = u.id WHERE m.id = ?",
      )
      .bind(id)
      .first<{
        id: number;
        author_id: number;
        content_md: string;
        rendered_html: string;
        media_json: string;
        translations_json: string | null;
        created_at: string;
        updated_at: string;
        display_name: string;
        avatar_url: string | null;
      }>();
    if (!row) {
      throw new AppError("NOT_FOUND", 404, "moments.notFound");
    }
    const moment: MomentDTO = {
      id: row.id,
      authorId: row.author_id,
      authorName: row.display_name,
      authorAvatar: row.avatar_url,
      contentMd: row.content_md,
      renderedHtml: row.rendered_html,
      media: safeJson<string[]>(row.media_json, []),
      translations: safeJson<MomentTranslationsMap>(row.translations_json, {}),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
    return c.json({ moment });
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
      const renderedHtml = await compileMomentHtml(input.contentMd, input.renderedHtml);
      const safeMedia = sanitizeMediaUrls(input.media);
      const safeTranslations = await sanitizeMomentTranslations(input.translations);
      const nowIso = new Date().toISOString();

      const batchResults = await db.batch([
        prepInsert(
          db,
          "moments",
          {
            author_id: user.id,
            content_md: input.contentMd,
            rendered_html: renderedHtml,
            media_json: JSON.stringify(safeMedia),
            translations_json: JSON.stringify(safeTranslations),
            created_at: nowIso,
            updated_at: nowIso,
          },
          { returning: true },
        ),
        prepareCacheEpochBumpStatement(db, nowIso),
      ]);

      const row = batchResults[0]?.results?.[0] as TableRow<"moments"> | undefined;
      if (!row) {
        throw new AppError("INTERNAL_ERROR", 500, "moments.createFailed");
      }
      const cacheEpoch = parseCacheEpochFromBatchResult(batchResults[1]);
      await emit?.parallel(
        "media:sync-references" as never,
        {
          db: c.get("rawDb"),
          refKind: "moment",
          refId: row.id,
          refLabel: `#${row.id}`,
          texts: [row.content_md, row.media_json, row.translations_json],
        } as never,
      );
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

  app.post(
    "/batch",
    requireAuth,
    validateJson(BatchMomentsSchema, "moments.invalidBatchPayload"),
    async (c) => {
      const user = c.get("user")!;
      const isAny = hasPermission(user.role, "moments:manage:any");
      const isOwn = hasPermission(user.role, "moments:manage:own", { isOwner: true });
      if (!isAny && !isOwn) {
        throw new AppError("FORBIDDEN", 403, "moments.notOwner");
      }

      const rawDb = c.get("rawDb");
      const input = c.req.valid<InferOutput<typeof BatchMomentsSchema>>("json");
      const uniqueIds = [...new Set(input.ids)];
      const chunks = chunkArray(uniqueIds, 80);
      const nowIso = new Date().toISOString();
      const epochStmt = prepareCacheEpochBumpStatement(rawDb, nowIso);
      const ownerClause = isAny ? "" : " AND author_id = ?";

      const deleteStmts = chunks.map((chunk) => {
        const placeholders = chunk.map(() => "?").join(", ");
        const args = isAny ? chunk : [...chunk, user.id];
        return rawDb
          .prepare(`DELETE FROM moments WHERE id IN (${placeholders})${ownerClause} RETURNING id`)
          .bind(...args);
      });

      const batchResults = await rawDb.batch([...deleteStmts, epochStmt]);
      const affectedIds: number[] = [];
      for (let i = 0; i < deleteStmts.length; i++) {
        for (const row of (batchResults[i]?.results ?? []) as Array<{ id?: number }>) {
          if (typeof row.id === "number") affectedIds.push(row.id);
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
      } satisfies BatchMomentsResponse);
    },
  );

  app.patch(
    "/:id",
    requireAuth,
    validateJson(UpsertMomentSchema, "moments.invalidPayload"),
    async (c) => {
      const user = c.get("user")!;
      const id = parseIdParam(c, "id", "moments.invalidId");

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
      const renderedHtml = await compileMomentHtml(input.contentMd, input.renderedHtml);
      const safeMedia = sanitizeMediaUrls(input.media);
      const safeTranslations = await sanitizeMomentTranslations(input.translations);
      const nowIso = new Date().toISOString();

      const batchResults = await db.batch([
        prepUpdate(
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
        ),
        prepareCacheEpochBumpStatement(db, nowIso),
      ]);

      const cacheEpoch = parseCacheEpochFromBatchResult(batchResults[1]);
      await emit?.parallel(
        "media:sync-references" as never,
        {
          db: c.get("rawDb"),
          refKind: "moment",
          refId: id,
          refLabel: `#${id}`,
          texts: [input.contentMd, JSON.stringify(safeMedia), JSON.stringify(safeTranslations)],
        } as never,
      );
      return c.json({ ok: true, cacheEpoch });
    },
  );

  app.delete("/:id", requireAuth, async (c) => {
    const user = c.get("user")!;
    const id = parseIdParam(c, "id", "moments.invalidId");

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

    const batchResults = await db.batch([
      prepDelete(db, "moments", { id }),
      prepareCacheEpochBumpStatement(db),
    ]);
    const cacheEpoch = parseCacheEpochFromBatchResult(batchResults[1]);
    await emit?.parallel(
      "media:sync-references" as never,
      {
        db: c.get("rawDb"),
        refKind: "moment",
        refId: id,
        refLabel: "",
        texts: [],
      } as never,
    );
    return c.json({ ok: true, cacheEpoch });
  });

  return app;
}
