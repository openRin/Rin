import {
  type BatchMomentsResponse,
  BatchMomentsSchema,
  type MomentDTO,
  type MomentTranslationsMap,
  UpsertMomentSchema,
} from "@openrin/blog-core/contracts";
import type { InferOutput, SupportedLocale } from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import {
  hasPermission,
  isMissingTableError,
  parseCacheEpochFromBatchResult,
  prepareCacheEpochBumpStatement,
  safeJson,
} from "@openrin/core";
import {
  batchStatements,
  chunkArray,
  prepDelete,
  prepInsert,
  prepUpdate,
  type TableRow,
} from "@openrin/db";
import { normalizeLocaleTag } from "@openrin/i18n/routing";
import { type MarkdownPluginHooks, RENDER_VERSION } from "@openrin/markdown/edge";
import type { PluginRuntimeContext } from "@openrin/plugin-kernel/server";
import type { ServerEnv } from "@openrin/server";
import { requireAuth } from "@openrin/server/auth";
import { AppError, validateJson } from "@openrin/server/errors";
import { parseIdParam, parsePagination } from "@openrin/server/utils";
import { fetchMomentsPageFast } from "./fast-reader.ts";
import {
  assertMomentManagePermission,
  compileMomentHtml,
  isMissingMomentRenderVersionColumnError,
  sanitizeMediaUrls,
  sanitizeMomentTranslations,
} from "./moments-helpers.ts";

const MEDIA_REF_CANDIDATE_RE = /\/blob\/|https?:\/\/|uploads\/|src=/i;

const hasMediaRefCandidate = (texts: ReadonlyArray<string | null | undefined>): boolean =>
  texts.some((t) => Boolean(t && MEDIA_REF_CANDIDATE_RE.test(t)));

function areMomentTranslationsUnchanged(
  incoming: InferOutput<typeof UpsertMomentSchema>["translations"],
  existingJson: string | null,
): boolean {
  const existing = safeJson<
    Record<string, { contentMd?: string; renderedHtml?: string } | undefined>
  >(existingJson, {});
  const next = (incoming ?? {}) as Record<
    string,
    { contentMd?: string; renderedHtml?: string } | undefined
  >;
  const existingKeys = Object.keys(existing);
  const nextKeys = Object.keys(next);
  if (existingKeys.length !== nextKeys.length) return false;
  for (const key of nextKeys) {
    if (!Object.hasOwn(existing, key)) return false;
    const prevItem = existing[key];
    const nextItem = next[key];
    if (!prevItem || !nextItem) return false;
    if (prevItem.contentMd !== nextItem.contentMd) return false;
    if (nextItem.renderedHtml !== undefined && prevItem.renderedHtml !== nextItem.renderedHtml) {
      return false;
    }
  }
  return true;
}

export function createMomentsRoutes(
  emit?: PluginRuntimeContext["emit"],
  getMarkdownHooks?: () => MarkdownPluginHooks | undefined,
) {
  const app = new Router<ServerEnv>();
  app.get("/", async (c) => {
    const { limit, offset } = parsePagination(c, { defaultLimit: 20, maxLimit: 50 });
    const locale = (normalizeLocaleTag(c.req.query("locale")) ?? undefined) as
      | SupportedLocale
      | undefined;
    const { localizeMoments } = await fetchMomentsPageFast(c.get("db"), {
      limit,
      offset,
      includeSite: false,
    });
    c.header("Cache-Control", "public, max-age=15, s-maxage=60, stale-while-revalidate=300");
    return c.json(localizeMoments(locale));
  });

  app.get("/:id", async (c) => {
    const id = parseIdParam(c, "id", "moments.invalidId");
    let row: {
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
    } | null = null;
    try {
      row = await c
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
    } catch (err) {
      if (!isMissingTableError(err)) throw err;
      throw new AppError("NOT_FOUND", 404, "moments.notFound");
    }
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
      assertMomentManagePermission(user.role, true, "moments.missingCreatePermission");

      const db = c.get("db");
      const input = c.req.valid<InferOutput<typeof UpsertMomentSchema>>("json");
      const markdownHooks = getMarkdownHooks?.();
      const renderedHtml = await compileMomentHtml(
        input.contentMd,
        input.renderedHtml,
        markdownHooks,
      );
      const safeMedia = sanitizeMediaUrls(input.media);
      const safeTranslations = await sanitizeMomentTranslations(input.translations, markdownHooks);
      const nowIso = new Date().toISOString();

      const insertMomentBatch = (withRenderVersion: boolean) =>
        db.batch([
          prepInsert(
            db,
            "moments",
            {
              author_id: user.id,
              content_md: input.contentMd,
              rendered_html: renderedHtml,
              media_json: JSON.stringify(safeMedia),
              translations_json: JSON.stringify(safeTranslations),
              ...(withRenderVersion ? { render_version: RENDER_VERSION } : {}),
              created_at: nowIso,
              updated_at: nowIso,
            },
            { returning: true },
          ),
          prepareCacheEpochBumpStatement(db, nowIso),
        ]);
      let batchResults: D1Result<unknown>[];
      try {
        batchResults = await insertMomentBatch(true);
      } catch (err) {
        if (!isMissingMomentRenderVersionColumnError(err)) throw err;
        batchResults = await insertMomentBatch(false);
      }

      const row = batchResults[0]?.results?.[0] as TableRow<"moments"> | undefined;
      if (!row) {
        throw new AppError("INTERNAL_ERROR", 500, "moments.createFailed");
      }
      const cacheEpoch = parseCacheEpochFromBatchResult(batchResults[1]);
      const refTexts = [row.content_md, row.media_json, row.translations_json];
      if (hasMediaRefCandidate(refTexts)) {
        await emit?.parallel(
          "media:sync-references" as never,
          {
            db: c.get("rawDb"),
            refKind: "moment",
            refId: row.id,
            refLabel: `#${row.id}`,
            texts: refTexts,
          } as never,
        );
      }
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
      assertMomentManagePermission(user.role, true);

      const rawDb = c.get("rawDb");
      const input = c.req.valid<InferOutput<typeof BatchMomentsSchema>>("json");
      const uniqueIds = [...new Set(input.ids)];
      if (uniqueIds.length === 0) {
        return c.json({
          ok: true,
          action: input.action,
          affectedCount: 0,
          affectedIds: [],
          cacheEpoch: 0,
        } satisfies BatchMomentsResponse);
      }
      const chunks = chunkArray(uniqueIds, 80);
      const nowIso = new Date().toISOString();
      const ownerClause = isAny ? "" : " AND author_id = ?";

      const deleteStmts = chunks.map((chunk) => {
        const placeholders = chunk.map(() => "?").join(", ");
        const args = isAny ? chunk : [...chunk, user.id];
        return rawDb
          .prepare(`DELETE FROM moments WHERE id IN (${placeholders})${ownerClause} RETURNING id`)
          .bind(...args);
      });

      const batchResults = await rawDb.batch(deleteStmts);
      const affectedIds: number[] = [];
      for (let i = 0; i < deleteStmts.length; i++) {
        for (const row of (batchResults[i]?.results ?? []) as Array<{ id?: number }>) {
          if (typeof row.id === "number") affectedIds.push(row.id);
        }
      }
      let cacheEpoch = 0;
      if (affectedIds.length > 0) {
        const epochRes = (await prepareCacheEpochBumpStatement(rawDb, nowIso).run()) as D1Result<{
          value_json?: string;
        }>;
        cacheEpoch = parseCacheEpochFromBatchResult(epochRes);
        try {
          await batchStatements(
            rawDb,
            chunkArray(affectedIds, 80).map((chunk) =>
              rawDb
                .prepare(
                  `DELETE FROM media_references WHERE ref_kind = 'moment' AND ref_id IN (${chunk.map(() => "?").join(", ")})`,
                )
                .bind(...chunk),
            ),
            50,
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (!msg.includes("no such table")) throw err;
        }
      } else {
      }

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
      const isAny = hasPermission(user.role, "moments:manage:any");
      type ExistingMomentRow = {
        author_id: number;
        content_md: string;
        rendered_html: string;
        media_json: string;
        translations_json: string | null;
        render_version?: number;
      };
      let hasRenderVersionCol = true;
      let existing: ExistingMomentRow | null;
      try {
        existing = await db
          .prepare(
            "SELECT author_id, content_md, rendered_html, media_json, translations_json, render_version FROM moments WHERE id = ? LIMIT 1",
          )
          .bind(id)
          .first<ExistingMomentRow>();
      } catch (err) {
        if (!isMissingMomentRenderVersionColumnError(err)) throw err;
        hasRenderVersionCol = false;
        existing = await db
          .prepare(
            "SELECT author_id, content_md, rendered_html, media_json, translations_json FROM moments WHERE id = ? LIMIT 1",
          )
          .bind(id)
          .first<ExistingMomentRow>();
      }
      if (!existing) {
        throw new AppError("NOT_FOUND", 404, "moments.notFound");
      }
      if (!isAny) {
        assertMomentManagePermission(user.role, existing.author_id === user.id);
      }

      const input = c.req.valid<InferOutput<typeof UpsertMomentSchema>>("json");
      const markdownHooks = getMarkdownHooks?.();
      const isStale = hasRenderVersionCol && Number(existing.render_version ?? 0) < RENDER_VERSION;
      const renderedHtml =
        !isStale && input.contentMd === existing.content_md && input.renderedHtml === undefined
          ? existing.rendered_html
          : await compileMomentHtml(input.contentMd, input.renderedHtml, markdownHooks);
      const safeMedia = sanitizeMediaUrls(input.media);
      const nextMediaJson = JSON.stringify(safeMedia);
      const translationsUnchanged = areMomentTranslationsUnchanged(
        input.translations,
        existing.translations_json,
      );
      const nextTranslationsJson =
        !isStale && translationsUnchanged
          ? (existing.translations_json ?? "{}")
          : JSON.stringify(await sanitizeMomentTranslations(input.translations, markdownHooks));
      if (
        !isStale &&
        input.contentMd === existing.content_md &&
        renderedHtml === existing.rendered_html &&
        nextMediaJson === existing.media_json &&
        translationsUnchanged
      ) {
        return c.json({ ok: true, cacheEpoch: 0 });
      }
      const nowIso = new Date().toISOString();

      const batchResults = await db.batch([
        prepUpdate(
          db,
          "moments",
          {
            content_md: input.contentMd,
            rendered_html: renderedHtml,
            media_json: nextMediaJson,
            translations_json: nextTranslationsJson,
            ...(hasRenderVersionCol ? { render_version: RENDER_VERSION } : {}),
            updated_at: nowIso,
          },
          { id },
          { returning: true },
        ),
        prepareCacheEpochBumpStatement(db, nowIso),
      ]);
      if (!batchResults[0]?.results?.[0]) {
        throw new AppError("NOT_FOUND", 404, "moments.notFound");
      }

      const cacheEpoch = parseCacheEpochFromBatchResult(batchResults[1]);
      const oldRefTexts = [existing.content_md, existing.media_json, existing.translations_json];
      const newRefTexts = [input.contentMd, nextMediaJson, nextTranslationsJson];
      if (hasMediaRefCandidate(oldRefTexts) || hasMediaRefCandidate(newRefTexts)) {
        await emit?.parallel(
          "media:sync-references" as never,
          {
            db: c.get("rawDb"),
            refKind: "moment",
            refId: id,
            refLabel: `#${id}`,
            texts: newRefTexts,
          } as never,
        );
      }
      return c.json({ ok: true, cacheEpoch });
    },
  );

  app.delete("/:id", requireAuth, async (c) => {
    const user = c.get("user")!;
    const id = parseIdParam(c, "id", "moments.invalidId");

    const db = c.get("db");
    const isAny = hasPermission(user.role, "moments:manage:any");
    if (!isAny) {
      const existing = await db
        .prepare("SELECT author_id FROM moments WHERE id = ? LIMIT 1")
        .bind(id)
        .first<{ author_id: number }>();
      if (!existing) {
        throw new AppError("NOT_FOUND", 404, "moments.notFound");
      }
      assertMomentManagePermission(user.role, existing.author_id === user.id);
    }

    const deleted = (
      await prepDelete(db, "moments", { id }, { returning: true }).all<TableRow<"moments">>()
    ).results?.[0];
    if (!deleted) {
      throw new AppError("NOT_FOUND", 404, "moments.notFound");
    }
    const epochRes = (await prepareCacheEpochBumpStatement(db).run()) as D1Result<{
      value_json?: string;
    }>;
    const cacheEpoch = parseCacheEpochFromBatchResult(epochRes);
    if (hasMediaRefCandidate([deleted.content_md, deleted.media_json, deleted.translations_json])) {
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
    }
    return c.json({ ok: true, cacheEpoch });
  });

  return app;
}
