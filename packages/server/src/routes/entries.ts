import { vValidator } from "@hono/valibot-validator";
import {
  type AdminEntryDetailDTO,
  type AdminEntryListItemDTO,
  type EntryFeatures,
  PatchTranslationRenderSchema,
  type StaleRenderItemDTO,
  type SupportedLocale,
  type TocItem,
  UpsertEntrySchema,
  type UpsertTranslationInput,
} from "@rin/contracts";
import { bumpCacheEpoch, canManageEntry, hasPermission } from "@rin/core";
import { entries, entryTags, entryTranslations, tags, users } from "@rin/db";
import {
  detectFeatures,
  extractPlainText,
  injectHeadingIdsAndExtractToc,
  RENDER_VERSION,
  renderMarkdownEdgeFallback,
  sanitizeRenderedHtml,
} from "@rin/markdown/edge";
import { and, asc, desc, eq, inArray, lt, or } from "drizzle-orm";
import { Hono } from "hono";
import { generateAiSummaryForEntry } from "../ai-summary.ts";
import type { ServerEnv } from "../env.ts";
import { AppError, errorPayload } from "../errors.ts";
import { deleteEntryFts, syncEntryFts } from "../fts.ts";
import { requireAuth } from "../middleware/auth.ts";
import { requireFeature } from "../middleware/feature.ts";
import { enqueueOrRunTask, type WaitUntilContext } from "../runtime.ts";

function slugifyTag(raw: string): string {
  const clean = raw
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}-]+/gu, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return clean || "tag";
}

function safeJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function compileTranslation(tr: UpsertTranslationInput) {
  if (tr.renderedHtml && tr.renderedHtml.trim().length > 0) {
    const clean = sanitizeRenderedHtml(tr.renderedHtml);
    const { html, toc: extractedToc } = injectHeadingIdsAndExtractToc(clean);
    const plainText = extractPlainText(html);
    const toc = tr.toc && tr.toc.length > 0 ? tr.toc : extractedToc;
    const features = tr.features ?? detectFeatures(tr.contentMd, html);
    return {
      renderedHtml: html,
      toc,
      features,
      plainText,
      renderVersion: tr.renderVersion ?? RENDER_VERSION,
      renderMode: tr.renderMode ?? ("browser-full" as const),
    };
  }

  return renderMarkdownEdgeFallback(tr.contentMd);
}

async function syncTagsForEntry(
  db: ReturnType<typeof import("@rin/db").createDb>,
  entryId: number,
  rawTagSlugs: readonly string[],
) {
  await db.delete(entryTags).where(eq(entryTags.entryId, entryId));

  const uniqueNames = [...new Set(rawTagSlugs.map((t) => t.trim()).filter(Boolean))];
  for (const name of uniqueNames) {
    const slug = slugifyTag(name);
    let tagRow = (await db.select().from(tags).where(eq(tags.slug, slug)).limit(1))[0];
    if (!tagRow) {
      const inserted = await db
        .insert(tags)
        .values({ slug, name })
        .onConflictDoNothing()
        .returning();
      tagRow = inserted[0] ?? (await db.select().from(tags).where(eq(tags.slug, slug)).limit(1))[0];
    }
    if (tagRow) {
      await db.insert(entryTags).values({ entryId, tagId: tagRow.id }).onConflictDoNothing();
    }
  }
}

export function createEntryRoutes() {
  const app = new Hono<ServerEnv>();
  app.use("*", requireAuth);

  app.get("/", async (c) => {
    const user = c.get("user")!;
    if (
      !hasPermission(user.role, "entries:manage:any") &&
      !hasPermission(user.role, "entries:manage:own")
    ) {
      throw new AppError("FORBIDDEN", 403, "Insufficient permissions to view admin entries");
    }

    const db = c.get("db");
    const typeFilter = c.req.query("type");
    const statusFilter = c.req.query("status");
    const conditions = [];

    if (typeFilter === "post" || typeFilter === "page") {
      conditions.push(eq(entries.type, typeFilter));
    }
    if (statusFilter === "draft" || statusFilter === "published" || statusFilter === "archived") {
      conditions.push(eq(entries.status, statusFilter));
    }
    if (!hasPermission(user.role, "entries:manage:any")) {
      conditions.push(eq(entries.authorId, user.id));
    }

    const entryRows = await db
      .select()
      .from(entries)
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(desc(entries.pinned), desc(entries.updatedAt), desc(entries.id));

    if (entryRows.length === 0) {
      return c.json({ items: [] as AdminEntryListItemDTO[] });
    }

    const entryIds = entryRows.map((row) => row.id);
    const authorIds = [...new Set(entryRows.map((row) => row.authorId))];

    const [translationRows, authorRows, tagJoinRows] = await Promise.all([
      db
        .select({
          entryId: entryTranslations.entryId,
          locale: entryTranslations.locale,
          title: entryTranslations.title,
          renderVersion: entryTranslations.renderVersion,
          renderMode: entryTranslations.renderMode,
        })
        .from(entryTranslations)
        .where(inArray(entryTranslations.entryId, entryIds))
        .orderBy(asc(entryTranslations.sortOrder), asc(entryTranslations.id)),
      db
        .select({ id: users.id, displayName: users.displayName })
        .from(users)
        .where(inArray(users.id, authorIds)),
      db
        .select({ entryId: entryTags.entryId, slug: tags.slug })
        .from(entryTags)
        .innerJoin(tags, eq(entryTags.tagId, tags.id))
        .where(inArray(entryTags.entryId, entryIds)),
    ]);

    const authorMap = new Map(authorRows.map((a) => [a.id, a.displayName]));
    const trMap = new Map<number, AdminEntryListItemDTO["translations"]>();
    for (const tr of translationRows) {
      const list = trMap.get(tr.entryId) ?? [];
      list.push({
        locale: tr.locale as SupportedLocale,
        title: tr.title,
        renderVersion: tr.renderVersion,
        renderMode: tr.renderMode,
      });
      trMap.set(tr.entryId, list);
    }

    const tagMap = new Map<number, string[]>();
    for (const row of tagJoinRows) {
      const list = tagMap.get(row.entryId) ?? [];
      list.push(row.slug);
      tagMap.set(row.entryId, list);
    }

    const items: AdminEntryListItemDTO[] = entryRows.map((row) => ({
      id: row.id,
      slug: row.slug,
      type: row.type,
      status: row.status,
      pinned: row.pinned,
      listed: row.listed,
      coverImage: row.coverImage,
      publishedAt: row.publishedAt,
      updatedAt: row.updatedAt,
      authorId: row.authorId,
      authorName: authorMap.get(row.authorId) ?? "Unknown",
      translations: trMap.get(row.id) ?? [],
      tagSlugs: tagMap.get(row.id) ?? [],
    }));

    return c.json({ items });
  });

  app.get("/stale-renders", async (c) => {
    const user = c.get("user")!;
    if (
      !hasPermission(user.role, "entries:manage:any") &&
      !hasPermission(user.role, "entries:manage:own")
    ) {
      throw new AppError("FORBIDDEN", 403, "Insufficient permissions");
    }

    const db = c.get("db");
    const isAny = hasPermission(user.role, "entries:manage:any");
    const rows = await db
      .select({
        entryId: entries.id,
        slug: entries.slug,
        authorId: entries.authorId,
        locale: entryTranslations.locale,
        title: entryTranslations.title,
        contentMd: entryTranslations.contentMd,
        renderVersion: entryTranslations.renderVersion,
        renderMode: entryTranslations.renderMode,
      })
      .from(entryTranslations)
      .innerJoin(entries, eq(entryTranslations.entryId, entries.id))
      .where(
        and(
          or(
            eq(entryTranslations.renderMode, "edge-fallback"),
            lt(entryTranslations.renderVersion, RENDER_VERSION),
          ),
          isAny ? undefined : eq(entries.authorId, user.id),
        ),
      );

    const items: StaleRenderItemDTO[] = rows.map((r) => ({
      entryId: r.entryId,
      slug: r.slug,
      locale: r.locale as SupportedLocale,
      title: r.title,
      contentMd: r.contentMd,
      renderVersion: r.renderVersion,
      renderMode: r.renderMode,
    }));

    return c.json({ items });
  });

  app.get("/:id", async (c) => {
    const user = c.get("user")!;
    const id = Number.parseInt(c.req.param("id"), 10);
    if (!Number.isFinite(id)) {
      throw new AppError("BAD_REQUEST", 400, "Invalid entry ID");
    }

    const db = c.get("db");
    const entryRow = (await db.select().from(entries).where(eq(entries.id, id)).limit(1))[0];
    if (!entryRow) {
      throw new AppError("NOT_FOUND", 404, "Entry not found");
    }
    if (!canManageEntry(user, entryRow.authorId)) {
      throw new AppError("FORBIDDEN", 403, "You do not have permission to view this entry");
    }

    const [translationRows, tagRows] = await Promise.all([
      db
        .select()
        .from(entryTranslations)
        .where(eq(entryTranslations.entryId, id))
        .orderBy(asc(entryTranslations.sortOrder), asc(entryTranslations.id)),
      db
        .select({ slug: tags.slug })
        .from(entryTags)
        .innerJoin(tags, eq(entryTags.tagId, tags.id))
        .where(eq(entryTags.entryId, id)),
    ]);

    const defaultFeatures: EntryFeatures = {
      hasCode: false,
      hasMath: false,
      hasMermaid: false,
      hasImages: false,
    };

    const detail: AdminEntryDetailDTO = {
      id: entryRow.id,
      slug: entryRow.slug,
      type: entryRow.type,
      status: entryRow.status,
      pinned: entryRow.pinned,
      listed: entryRow.listed,
      coverImage: entryRow.coverImage,
      publishedAt: entryRow.publishedAt,
      updatedAt: entryRow.updatedAt,
      authorId: entryRow.authorId,
      tagSlugs: tagRows.map((t) => t.slug),
      translations: translationRows.map((tr) => ({
        id: tr.id,
        locale: tr.locale as SupportedLocale,
        title: tr.title,
        summary: tr.summary,
        aiSummary: tr.aiSummary,
        contentMd: tr.contentMd,
        renderedHtml: tr.renderedHtml,
        toc: safeJson<TocItem[]>(tr.tocJson, []),
        features: safeJson<EntryFeatures>(tr.featuresJson, defaultFeatures),
        renderVersion: tr.renderVersion,
        renderMode: tr.renderMode,
      })),
    };

    return c.json(detail);
  });

  app.post(
    "/",
    vValidator("json", UpsertEntrySchema, (result, c) => {
      if (!result.success) {
        return c.json(
          errorPayload("VALIDATION_ERROR", "Invalid entry payload", result.issues),
          400,
        );
      }
    }),
    async (c) => {
      const user = c.get("user")!;
      if (!hasPermission(user.role, "entries:manage:own", { isOwner: true })) {
        throw new AppError("FORBIDDEN", 403, "Missing permission to create entries");
      }

      const db = c.get("db");
      const input = c.req.valid("json");

      const existing = await db
        .select({ id: entries.id })
        .from(entries)
        .where(eq(entries.slug, input.slug))
        .limit(1);
      if (existing.length > 0) {
        throw new AppError("CONFLICT", 409, `Slug "${input.slug}" already exists`);
      }

      const nowIso = new Date().toISOString();
      const publishedAt =
        input.status === "published" ? (input.publishedAt ?? nowIso) : input.publishedAt;

      const inserted = await db
        .insert(entries)
        .values({
          slug: input.slug,
          type: input.type,
          status: input.status,
          authorId: user.id,
          coverImage: input.coverImage ?? null,
          pinned: input.pinned,
          listed: input.listed,
          publishedAt,
          updatedAt: nowIso,
        })
        .returning();

      const created = inserted[0];
      if (!created) {
        throw new AppError("INTERNAL_ERROR", 500, "Failed to create entry");
      }

      const ftsPayload = [];
      for (const [sortOrder, tr] of input.translations.entries()) {
        const compiled = compileTranslation(tr);
        await db.insert(entryTranslations).values({
          entryId: created.id,
          locale: tr.locale,
          title: tr.title,
          summary: tr.summary,
          aiSummary: tr.aiSummary?.trim() || null,
          contentMd: tr.contentMd,
          renderedHtml: compiled.renderedHtml,
          tocJson: JSON.stringify(compiled.toc),
          featuresJson: JSON.stringify(compiled.features),
          renderVersion: compiled.renderVersion,
          renderMode: compiled.renderMode,
          plainText: compiled.plainText,
          sortOrder,
          updatedAt: nowIso,
        });
        ftsPayload.push({
          locale: tr.locale,
          title: tr.title,
          summary: tr.summary,
          plainText: compiled.plainText,
        });
      }

      await syncTagsForEntry(db, created.id, input.tagSlugs);
      await syncEntryFts(c.get("rawDb"), created.id, created.status, ftsPayload);
      const cacheEpoch = await bumpCacheEpoch(db);

      return c.json({ id: created.id, slug: created.slug, cacheEpoch }, 201);
    },
  );

  app.put(
    "/:id",
    vValidator("json", UpsertEntrySchema, (result, c) => {
      if (!result.success) {
        return c.json(
          errorPayload("VALIDATION_ERROR", "Invalid entry update payload", result.issues),
          400,
        );
      }
    }),
    async (c) => {
      const user = c.get("user")!;
      const id = Number.parseInt(c.req.param("id"), 10);
      if (!Number.isFinite(id)) {
        throw new AppError("BAD_REQUEST", 400, "Invalid entry ID");
      }

      const db = c.get("db");
      const existing = (await db.select().from(entries).where(eq(entries.id, id)).limit(1))[0];
      if (!existing) {
        throw new AppError("NOT_FOUND", 404, "Entry not found");
      }
      if (!canManageEntry(user, existing.authorId)) {
        throw new AppError("FORBIDDEN", 403, "You do not own this entry");
      }

      const input = c.req.valid("json");
      if (input.slug !== existing.slug) {
        const collision = await db
          .select({ id: entries.id })
          .from(entries)
          .where(eq(entries.slug, input.slug))
          .limit(1);
        if (collision.length > 0) {
          throw new AppError("CONFLICT", 409, `Slug "${input.slug}" already exists`);
        }
      }

      const nowIso = new Date().toISOString();
      const publishedAt =
        input.status === "published"
          ? (input.publishedAt ?? existing.publishedAt ?? nowIso)
          : (input.publishedAt ?? existing.publishedAt);

      await db
        .update(entries)
        .set({
          slug: input.slug,
          type: input.type,
          status: input.status,
          coverImage: input.coverImage ?? null,
          pinned: input.pinned,
          listed: input.listed,
          publishedAt,
          updatedAt: nowIso,
        })
        .where(eq(entries.id, id));

      // Preserve existing aiSummary per locale across edits
      const prevTranslations = await db
        .select({ locale: entryTranslations.locale, aiSummary: entryTranslations.aiSummary })
        .from(entryTranslations)
        .where(eq(entryTranslations.entryId, id));
      const aiSummaryMap = new Map(prevTranslations.map((t) => [t.locale, t.aiSummary]));

      await db.delete(entryTranslations).where(eq(entryTranslations.entryId, id));

      const ftsPayload = [];
      for (const [sortOrder, tr] of input.translations.entries()) {
        const compiled = compileTranslation(tr);
        await db.insert(entryTranslations).values({
          entryId: id,
          locale: tr.locale,
          title: tr.title,
          summary: tr.summary,
          aiSummary:
            tr.aiSummary !== undefined
              ? tr.aiSummary?.trim() || null
              : (aiSummaryMap.get(tr.locale) ?? null),
          contentMd: tr.contentMd,
          renderedHtml: compiled.renderedHtml,
          tocJson: JSON.stringify(compiled.toc),
          featuresJson: JSON.stringify(compiled.features),
          renderVersion: compiled.renderVersion,
          renderMode: compiled.renderMode,
          plainText: compiled.plainText,
          sortOrder,
          updatedAt: nowIso,
        });
        ftsPayload.push({
          locale: tr.locale,
          title: tr.title,
          summary: tr.summary,
          plainText: compiled.plainText,
        });
      }

      await syncTagsForEntry(db, id, input.tagSlugs);
      await syncEntryFts(c.get("rawDb"), id, input.status, ftsPayload);
      const cacheEpoch = await bumpCacheEpoch(db);

      return c.json({ id, slug: input.slug, cacheEpoch });
    },
  );

  app.patch(
    "/:id/translations/:locale/render",
    vValidator("json", PatchTranslationRenderSchema, (result, c) => {
      if (!result.success) {
        return c.json(
          errorPayload("VALIDATION_ERROR", "Invalid render payload", result.issues),
          400,
        );
      }
    }),
    async (c) => {
      const user = c.get("user")!;
      const id = Number.parseInt(c.req.param("id"), 10);
      const locale = c.req.param("locale");
      if (!Number.isFinite(id)) {
        throw new AppError("BAD_REQUEST", 400, "Invalid entry ID");
      }

      const db = c.get("db");
      const entryRow = (await db.select().from(entries).where(eq(entries.id, id)).limit(1))[0];
      if (!entryRow) {
        throw new AppError("NOT_FOUND", 404, "Entry not found");
      }
      if (!canManageEntry(user, entryRow.authorId)) {
        throw new AppError("FORBIDDEN", 403, "You do not own this entry");
      }

      const input = c.req.valid("json");
      const clean = sanitizeRenderedHtml(input.renderedHtml);
      const { html, toc: extractedToc } = injectHeadingIdsAndExtractToc(clean);
      const plainText = extractPlainText(html);
      const toc = input.toc && input.toc.length > 0 ? input.toc : extractedToc;
      const features = input.features ?? detectFeatures("", html);

      await db
        .update(entryTranslations)
        .set({
          renderedHtml: html,
          tocJson: JSON.stringify(toc),
          featuresJson: JSON.stringify(features),
          renderVersion: input.renderVersion,
          renderMode: input.renderMode,
          plainText,
          updatedAt: new Date().toISOString(),
        })
        .where(and(eq(entryTranslations.entryId, id), eq(entryTranslations.locale, locale)));

      const cacheEpoch = await bumpCacheEpoch(db);
      return c.json({ ok: true, cacheEpoch });
    },
  );

  app.delete("/:id", async (c) => {
    const user = c.get("user")!;
    const id = Number.parseInt(c.req.param("id"), 10);
    if (!Number.isFinite(id)) {
      throw new AppError("BAD_REQUEST", 400, "Invalid entry ID");
    }

    const db = c.get("db");
    const existing = (await db.select().from(entries).where(eq(entries.id, id)).limit(1))[0];
    if (!existing) {
      throw new AppError("NOT_FOUND", 404, "Entry not found");
    }
    if (!canManageEntry(user, existing.authorId)) {
      throw new AppError("FORBIDDEN", 403, "You do not own this entry");
    }

    await deleteEntryFts(c.get("rawDb"), id);
    await db.delete(entries).where(eq(entries.id, id));
    const cacheEpoch = await bumpCacheEpoch(db);

    return c.json({ ok: true, cacheEpoch });
  });

  app.post("/:id/ai-summary", requireFeature("ai-summary"), async (c) => {
    const user = c.get("user")!;
    const id = Number.parseInt(c.req.param("id"), 10);
    if (!Number.isFinite(id)) {
      throw new AppError("BAD_REQUEST", 400, "Invalid entry ID");
    }

    const db = c.get("db");
    const existing = (await db.select().from(entries).where(eq(entries.id, id)).limit(1))[0];
    if (!existing) {
      throw new AppError("NOT_FOUND", 404, "Entry not found");
    }
    if (!canManageEntry(user, existing.authorId)) {
      throw new AppError("FORBIDDEN", 403, "You do not own this entry");
    }

    let locale: string | undefined;
    let override: { title?: string; contentMd?: string } | undefined;
    try {
      const body = (await c.req.json()) as {
        locale?: string;
        title?: string;
        contentMd?: string;
      };
      if (typeof body?.locale === "string" && body.locale.trim()) {
        locale = body.locale.trim();
      }
      if (typeof body?.title === "string" || typeof body?.contentMd === "string") {
        override = {
          title: typeof body.title === "string" ? body.title : undefined,
          contentMd: typeof body.contentMd === "string" ? body.contentMd : undefined,
        };
      }
    } catch {
      // Optional body
    }

    let execCtx: WaitUntilContext | undefined;
    try {
      execCtx = c.executionCtx;
    } catch {
      execCtx = undefined;
    }

    if (c.env.TASK_QUEUE) {
      await enqueueOrRunTask(
        c.env,
        execCtx,
        { type: "ai-summary", data: { entryId: id, locale } },
        async () => {
          await generateAiSummaryForEntry(db, id, locale);
        },
      );
      return c.json({ ok: true, queued: true });
    }

    const res = await generateAiSummaryForEntry(db, id, locale, override);

    return c.json({
      ok: res.ok,
      queued: false,
      aiSummary: res.aiSummary,
      reason: res.reason,
    });
  });

  return app;
}
