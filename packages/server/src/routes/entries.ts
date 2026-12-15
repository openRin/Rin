import {
  type AdminEntryDetailDTO,
  type AdminEntryListItemDTO,
  type EntryFeatures,
  type InferOutput,
  PatchTranslationRenderSchema,
  type StaleRenderItemDTO,
  type SupportedLocale,
  type TocItem,
  UpsertEntrySchema,
  type UpsertTranslationInput,
} from "@openrin/contracts";
import { bumpCacheEpoch, canManageEntry, hasPermission } from "@openrin/core";
import {
  deleteRow,
  findMany,
  findOne,
  insertRow,
  prepDelete,
  prepInsert,
  queryAll,
  sql,
  updateRow,
} from "@openrin/db";
import {
  detectFeatures,
  extractPlainText,
  injectHeadingIdsAndExtractToc,
  RENDER_VERSION,
  renderMarkdownEdgeFallback,
  sanitizeRenderedHtml,
} from "@openrin/markdown/edge";
import { generateAiSummaryForEntry } from "../ai-summary.ts";
import { resolveTaskQueue } from "../cf-bindings.ts";
import type { ServerEnv } from "../env.ts";
import { AppError, resolveRequestLocaleFromContext, validateJson } from "../errors.ts";
import { deleteEntryFts, syncEntryFts } from "../fts.ts";
import { requireAuth } from "../middleware/auth.ts";
import { requireFeature } from "../middleware/feature.ts";
import { Router } from "../router.ts";
import { enqueueOrRunTask } from "../runtime.ts";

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

async function syncTagsForEntry(db: D1Database, entryId: number, rawTagSlugs: readonly string[]) {
  await db.batch([prepDelete(db, "entry_tags", { entry_id: entryId })]);

  const uniqueNames = [...new Set(rawTagSlugs.map((t) => t.trim()).filter(Boolean))];
  const nowIso = new Date().toISOString();
  for (const name of uniqueNames) {
    const slug = slugifyTag(name);
    let tagRow = await findOne(db, "tags", { slug });
    if (!tagRow) {
      await db.batch([
        prepInsert(db, "tags", { slug, name, created_at: nowIso }, { onConflict: "DO NOTHING" }),
      ]);
      tagRow = await findOne(db, "tags", { slug });
    }
    if (tagRow) {
      await db.batch([
        prepInsert(
          db,
          "entry_tags",
          { entry_id: entryId, tag_id: tagRow.id, created_at: nowIso },
          { onConflict: "DO NOTHING" },
        ),
      ]);
    }
  }
}

export function createEntryRoutes() {
  const app = new Router<ServerEnv>();
  app.use("*", requireAuth);

  app.get("/", async (c) => {
    const user = c.get("user")!;
    if (
      !hasPermission(user.role, "entries:manage:any") &&
      !hasPermission(user.role, "entries:manage:own")
    ) {
      throw new AppError("FORBIDDEN", 403, "entries.insufficientListPermission");
    }

    const db = c.get("db");
    const typeFilter = c.req.query("type");
    const statusFilter = c.req.query("status");
    const entryRows = await findMany(db, "entries", {
      where: {
        type: typeFilter === "post" || typeFilter === "page" ? typeFilter : undefined,
        status:
          statusFilter === "draft" || statusFilter === "published" || statusFilter === "archived"
            ? statusFilter
            : undefined,
        author_id: !hasPermission(user.role, "entries:manage:any") ? user.id : undefined,
      },
      orderBy: "pinned DESC, updated_at DESC, id DESC",
    });

    if (entryRows.length === 0) {
      return c.json({ items: [] as AdminEntryListItemDTO[] });
    }

    const entryIds = entryRows.map((row) => row.id);
    const authorIds = [...new Set(entryRows.map((row) => row.author_id))];

    const [translationRows, authorRows, tagJoinRows] = await Promise.all([
      queryAll<{
        entry_id: number;
        locale: string;
        title: string;
        render_version: number;
        render_mode: string;
      }>(
        db,
        sql`SELECT entry_id, locale, title, render_version, render_mode FROM entry_translations WHERE entry_id IN ${sql.in(entryIds)} ORDER BY sort_order ASC, id ASC`,
      ),
      queryAll<{ id: number; display_name: string }>(
        db,
        sql`SELECT id, display_name FROM users WHERE id IN ${sql.in(authorIds)}`,
      ),
      queryAll<{ entry_id: number; slug: string }>(
        db,
        sql`SELECT et.entry_id, t.slug FROM entry_tags et INNER JOIN tags t ON et.tag_id = t.id WHERE et.entry_id IN ${sql.in(entryIds)}`,
      ),
    ]);

    const authorMap = new Map(authorRows.map((a) => [a.id, a.display_name]));
    const trMap = new Map<number, AdminEntryListItemDTO["translations"]>();
    for (const tr of translationRows) {
      const list = trMap.get(tr.entry_id) ?? [];
      list.push({
        locale: tr.locale as SupportedLocale,
        title: tr.title,
        renderVersion: tr.render_version,
        renderMode: tr.render_mode as AdminEntryListItemDTO["translations"][number]["renderMode"],
      });
      trMap.set(tr.entry_id, list);
    }

    const tagMap = new Map<number, string[]>();
    for (const row of tagJoinRows) {
      const list = tagMap.get(row.entry_id) ?? [];
      list.push(row.slug);
      tagMap.set(row.entry_id, list);
    }

    const items: AdminEntryListItemDTO[] = entryRows.map((row) => ({
      id: row.id,
      slug: row.slug,
      type: row.type as AdminEntryListItemDTO["type"],
      status: row.status as AdminEntryListItemDTO["status"],
      pinned: Boolean(row.pinned),
      listed: Boolean(row.listed),
      coverImage: row.cover_image,
      publishedAt: row.published_at,
      updatedAt: row.updated_at,
      authorId: row.author_id,
      authorName: authorMap.get(row.author_id) ?? "Unknown",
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
      throw new AppError("FORBIDDEN", 403, "entries.insufficientPermission");
    }

    const db = c.get("db");
    const isAny = hasPermission(user.role, "entries:manage:any");
    const authorFilter = isAny ? sql`` : sql` AND e.author_id = ${user.id}`;
    const rows = await queryAll<{
      entry_id: number;
      slug: string;
      locale: string;
      title: string;
      content_md: string;
      render_version: number;
      render_mode: string;
    }>(
      db,
      sql`SELECT e.id AS entry_id, e.slug, t.locale, t.title, t.content_md, t.render_version, t.render_mode FROM entry_translations t INNER JOIN entries e ON t.entry_id = e.id WHERE (t.render_mode = 'edge-fallback' OR t.render_version < ${RENDER_VERSION})${authorFilter}`,
    );

    const items: StaleRenderItemDTO[] = rows.map((r) => ({
      entryId: r.entry_id,
      slug: r.slug,
      locale: r.locale as SupportedLocale,
      title: r.title,
      contentMd: r.content_md,
      renderVersion: r.render_version,
      renderMode: r.render_mode as StaleRenderItemDTO["renderMode"],
    }));

    return c.json({ items });
  });

  app.get("/:id", async (c) => {
    const user = c.get("user")!;
    const id = Number.parseInt(c.req.param("id"), 10);
    if (!Number.isFinite(id)) {
      throw new AppError("BAD_REQUEST", 400, "entries.invalidId");
    }

    const db = c.get("db");
    const entryRow = await findOne(db, "entries", { id });
    if (!entryRow) {
      throw new AppError("NOT_FOUND", 404, "entries.notFound");
    }
    if (!canManageEntry(user, entryRow.author_id)) {
      throw new AppError("FORBIDDEN", 403, "entries.noViewPermission");
    }

    const [translationRows, tagRows] = await Promise.all([
      findMany(db, "entry_translations", {
        where: { entry_id: id },
        orderBy: "sort_order ASC, id ASC",
      }),
      queryAll<{ slug: string }>(
        db,
        sql`SELECT t.slug FROM entry_tags et INNER JOIN tags t ON et.tag_id = t.id WHERE et.entry_id = ${id}`,
      ),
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
      type: entryRow.type as AdminEntryDetailDTO["type"],
      status: entryRow.status as AdminEntryDetailDTO["status"],
      pinned: Boolean(entryRow.pinned),
      listed: Boolean(entryRow.listed),
      coverImage: entryRow.cover_image,
      publishedAt: entryRow.published_at,
      updatedAt: entryRow.updated_at,
      authorId: entryRow.author_id,
      tagSlugs: tagRows.map((t) => t.slug),
      translations: translationRows.map((tr) => ({
        id: tr.id,
        locale: tr.locale as SupportedLocale,
        title: tr.title,
        summary: tr.summary,
        aiSummary: tr.ai_summary,
        contentMd: tr.content_md,
        renderedHtml: tr.rendered_html,
        toc: safeJson<TocItem[]>(tr.toc_json, []),
        features: safeJson<EntryFeatures>(tr.features_json, defaultFeatures),
        renderVersion: tr.render_version,
        renderMode: tr.render_mode as AdminEntryDetailDTO["translations"][number]["renderMode"],
      })),
    };

    return c.json(detail);
  });

  app.post("/", validateJson(UpsertEntrySchema, "entries.invalidPayload"), async (c) => {
    const user = c.get("user")!;
    if (!hasPermission(user.role, "entries:manage:own", { isOwner: true })) {
      throw new AppError("FORBIDDEN", 403, "entries.missingCreatePermission");
    }

    const db = c.get("db");
    const input = c.req.valid<InferOutput<typeof UpsertEntrySchema>>("json");
    const rawSlug = input.slug?.trim() ?? "";

    if (rawSlug) {
      const existing = await findOne(db, "entries", { slug: rawSlug });
      if (existing) {
        throw new AppError("CONFLICT", 409, "entries.slugExists", {
          params: { slug: rawSlug },
        });
      }
    }

    const nowIso = new Date().toISOString();
    const publishedAt =
      input.status === "published" ? (input.publishedAt ?? nowIso) : input.publishedAt;

    const created = await insertRow(db, "entries", {
      slug: rawSlug || `__pending_${crypto.randomUUID()}`,
      type: input.type,
      status: input.status,
      author_id: user.id,
      cover_image: input.coverImage ?? null,
      pinned: input.pinned ? 1 : 0,
      listed: input.listed ? 1 : 0,
      published_at: publishedAt,
      created_at: nowIso,
      updated_at: nowIso,
    });

    let finalSlug = rawSlug;
    if (!finalSlug) {
      const idSlug = String(created.id);
      const taken = await findOne(db, "entries", { slug: idSlug });
      finalSlug = taken ? `post-${created.id}` : idSlug;
      await updateRow(db, "entries", { slug: finalSlug }, { id: created.id });
    }

    const ftsPayload = [];
    const trStmts: D1PreparedStatement[] = [];
    for (const [sortOrder, tr] of input.translations.entries()) {
      const compiled = compileTranslation(tr);
      trStmts.push(
        prepInsert(db, "entry_translations", {
          entry_id: created.id,
          locale: tr.locale,
          title: tr.title,
          summary: tr.summary,
          ai_summary: tr.aiSummary?.trim() || null,
          content_md: tr.contentMd,
          rendered_html: compiled.renderedHtml,
          toc_json: JSON.stringify(compiled.toc),
          features_json: JSON.stringify(compiled.features),
          render_version: compiled.renderVersion,
          render_mode: compiled.renderMode,
          plain_text: compiled.plainText,
          sort_order: sortOrder,
          updated_at: nowIso,
        }),
      );
      ftsPayload.push({
        locale: tr.locale,
        title: tr.title,
        summary: tr.summary,
        plainText: compiled.plainText,
      });
    }
    if (trStmts.length > 0) await db.batch(trStmts);

    await syncTagsForEntry(db, created.id, input.tagSlugs);
    await syncEntryFts(c.get("rawDb"), created.id, created.status, ftsPayload);
    const cacheEpoch = await bumpCacheEpoch(db);

    return c.json({ id: created.id, slug: finalSlug, cacheEpoch }, 201);
  });

  app.put("/:id", validateJson(UpsertEntrySchema, "entries.invalidUpdatePayload"), async (c) => {
    const user = c.get("user")!;
    const id = Number.parseInt(c.req.param("id"), 10);
    if (!Number.isFinite(id)) {
      throw new AppError("BAD_REQUEST", 400, "entries.invalidId");
    }

    const db = c.get("db");
    const existing = await findOne(db, "entries", { id });
    if (!existing) {
      throw new AppError("NOT_FOUND", 404, "entries.notFound");
    }
    if (!canManageEntry(user, existing.author_id)) {
      throw new AppError("FORBIDDEN", 403, "entries.notOwner");
    }

    const input = c.req.valid<InferOutput<typeof UpsertEntrySchema>>("json");
    const rawSlug = input.slug?.trim() ?? "";
    let nextSlug = rawSlug;
    if (!nextSlug) {
      const idSlug = String(id);
      if (existing.slug === idSlug) {
        nextSlug = idSlug;
      } else {
        const taken = await findOne(db, "entries", { slug: idSlug });
        nextSlug = taken && taken.id !== id ? `post-${id}` : idSlug;
      }
    }
    if (nextSlug !== existing.slug) {
      const collision = await findOne(db, "entries", { slug: nextSlug });
      if (collision && collision.id !== id) {
        throw new AppError("CONFLICT", 409, "entries.slugExists", {
          params: { slug: nextSlug },
        });
      }
    }

    const nowIso = new Date().toISOString();
    const publishedAt =
      input.status === "published"
        ? (input.publishedAt ?? existing.published_at ?? nowIso)
        : (input.publishedAt ?? existing.published_at);

    await updateRow(
      db,
      "entries",
      {
        slug: nextSlug,
        type: input.type,
        status: input.status,
        cover_image: input.coverImage ?? null,
        pinned: input.pinned ? 1 : 0,
        listed: input.listed ? 1 : 0,
        published_at: publishedAt,
        updated_at: nowIso,
      },
      { id },
    );

    // Preserve existing aiSummary per locale across edits
    const prevTranslations = await findMany(db, "entry_translations", {
      where: { entry_id: id },
    });
    const aiSummaryMap = new Map(prevTranslations.map((t) => [t.locale, t.ai_summary]));

    const ftsPayload = [];
    const trStmts: D1PreparedStatement[] = [prepDelete(db, "entry_translations", { entry_id: id })];
    for (const [sortOrder, tr] of input.translations.entries()) {
      const compiled = compileTranslation(tr);
      trStmts.push(
        prepInsert(db, "entry_translations", {
          entry_id: id,
          locale: tr.locale,
          title: tr.title,
          summary: tr.summary,
          ai_summary:
            tr.aiSummary !== undefined
              ? tr.aiSummary?.trim() || null
              : (aiSummaryMap.get(tr.locale) ?? null),
          content_md: tr.contentMd,
          rendered_html: compiled.renderedHtml,
          toc_json: JSON.stringify(compiled.toc),
          features_json: JSON.stringify(compiled.features),
          render_version: compiled.renderVersion,
          render_mode: compiled.renderMode,
          plain_text: compiled.plainText,
          sort_order: sortOrder,
          updated_at: nowIso,
        }),
      );
      ftsPayload.push({
        locale: tr.locale,
        title: tr.title,
        summary: tr.summary,
        plainText: compiled.plainText,
      });
    }
    await db.batch(trStmts);

    await syncTagsForEntry(db, id, input.tagSlugs);
    await syncEntryFts(c.get("rawDb"), id, input.status, ftsPayload);
    const cacheEpoch = await bumpCacheEpoch(db);

    return c.json({ id, slug: nextSlug, cacheEpoch });
  });

  app.patch(
    "/:id/translations/:locale/render",
    validateJson(PatchTranslationRenderSchema, "entries.invalidRenderPayload"),
    async (c) => {
      const user = c.get("user")!;
      const id = Number.parseInt(c.req.param("id"), 10);
      const locale = c.req.param("locale");
      if (!Number.isFinite(id)) {
        throw new AppError("BAD_REQUEST", 400, "Invalid entry ID");
      }

      const db = c.get("db");
      const entryRow = await findOne(db, "entries", { id });
      if (!entryRow) {
        throw new AppError("NOT_FOUND", 404, "Entry not found");
      }
      if (!canManageEntry(user, entryRow.author_id)) {
        throw new AppError("FORBIDDEN", 403, "You do not own this entry");
      }

      const input = c.req.valid<InferOutput<typeof PatchTranslationRenderSchema>>("json");
      const clean = sanitizeRenderedHtml(input.renderedHtml);
      const { html, toc: extractedToc } = injectHeadingIdsAndExtractToc(clean);
      const plainText = extractPlainText(html);
      const toc = input.toc && input.toc.length > 0 ? input.toc : extractedToc;
      const features = input.features ?? detectFeatures("", html);

      await updateRow(
        db,
        "entry_translations",
        {
          rendered_html: html,
          toc_json: JSON.stringify(toc),
          features_json: JSON.stringify(features),
          render_version: input.renderVersion,
          render_mode: input.renderMode,
          plain_text: plainText,
          updated_at: new Date().toISOString(),
        },
        { entry_id: id, locale },
      );

      const cacheEpoch = await bumpCacheEpoch(db);
      return c.json({ ok: true, cacheEpoch });
    },
  );

  app.delete("/:id", async (c) => {
    const user = c.get("user")!;
    const id = Number.parseInt(c.req.param("id"), 10);
    if (!Number.isFinite(id)) {
      throw new AppError("BAD_REQUEST", 400, "entries.invalidId");
    }

    const db = c.get("db");
    const existing = await findOne(db, "entries", { id });
    if (!existing) {
      throw new AppError("NOT_FOUND", 404, "entries.notFound");
    }
    if (!canManageEntry(user, existing.author_id)) {
      throw new AppError("FORBIDDEN", 403, "entries.notOwner");
    }

    await deleteEntryFts(c.get("rawDb"), id);
    await deleteRow(db, "entries", { id });
    const cacheEpoch = await bumpCacheEpoch(db);

    return c.json({ ok: true, cacheEpoch });
  });

  app.post("/:id/ai-summary", requireFeature("ai-summary"), async (c) => {
    const user = c.get("user")!;
    const id = Number.parseInt(c.req.param("id"), 10);
    if (!Number.isFinite(id)) {
      throw new AppError("BAD_REQUEST", 400, "entries.invalidId");
    }

    const db = c.get("db");
    const existing = await findOne(db, "entries", { id });
    if (!existing) {
      throw new AppError("NOT_FOUND", 404, "entries.notFound");
    }
    if (!canManageEntry(user, existing.author_id)) {
      throw new AppError("FORBIDDEN", 403, "entries.notOwner");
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

    if (resolveTaskQueue(c.env)) {
      await enqueueOrRunTask(
        c.env,
        c.executionCtx,
        { type: "ai-summary", data: { entryId: id, locale } },
        async () => {
          await generateAiSummaryForEntry(db, id, locale, undefined, "en", c.env);
        },
      );
      return c.json({ ok: true, queued: true });
    }

    const res = await generateAiSummaryForEntry(
      db,
      id,
      locale,
      override,
      resolveRequestLocaleFromContext(c),
      c.env,
    );

    return c.json({
      ok: res.ok,
      queued: false,
      aiSummary: res.aiSummary,
      reason: res.reason,
    });
  });

  return app;
}
