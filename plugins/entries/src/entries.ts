import {
  type AdminEntryDetailDTO,
  type AdminEntryListItemDTO,
  type EntryFeatures,
  type InferOutput,
  type RinD1Database,
  type SupportedLocale,
  type TocItem,
  UpsertEntrySchema,
} from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import {
  canManageEntry,
  hasPermission,
  parseCacheEpochFromBatchResult,
  prepareCacheEpochBumpStatement,
} from "@openrin/core";
import { findOne, insertRow, prepDelete, prepInsert, prepUpdate, type TableRow } from "@openrin/db";
import type { ServerEnv } from "@openrin/server";
import { requireAuth } from "@openrin/server/auth";
import { resolveTaskQueue } from "@openrin/server/bindings";
import { AppError, resolveRequestLocaleFromContext, validateJson } from "@openrin/server/errors";
import { parseIdParam, parseOptionalPagination, safeJsonParse } from "@openrin/server/utils";
import {
  COMPILE_TRANSLATION_TASK,
  compileEntryTranslationTask,
  MAX_INLINE_QUEUE_HTML_BYTES,
} from "./translation-compile.ts";

function isUniqueSlugError(err: unknown): boolean {
  return err instanceof Error && /UNIQUE constraint failed/i.test(err.message);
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
    const validType = typeFilter === "post" || typeFilter === "page" ? typeFilter : undefined;
    const validStatus =
      statusFilter === "draft" || statusFilter === "published" || statusFilter === "archived"
        ? statusFilter
        : undefined;
    const authorIdFilter = !hasPermission(user.role, "entries:manage:any") ? user.id : undefined;

    const conditions: string[] = [];
    const args: unknown[] = [];
    if (validType) {
      conditions.push("e.type = ?");
      args.push(validType);
    }
    if (validStatus) {
      conditions.push("e.status = ?");
      args.push(validStatus);
    }
    if (authorIdFilter !== undefined) {
      conditions.push("e.author_id = ?");
      args.push(authorIdFilter);
    }
    const host = c.get("pluginHost");
    if (host) {
      await host.kernel.events.serial("entries:filter", {
        query: c.req.query(),
        conditions,
        params: args,
      });
    }
    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")} ` : "";
    const pagination = parseOptionalPagination(c, { defaultLimit: 20, maxLimit: 100 });

    let total = 0;
    let entryRows: Array<TableRow<"entries"> & { author_name: string | null }> = [];
    let translationRows: Array<{
      entry_id: number;
      locale: string;
      title: string;
      render_version: number;
      render_mode: string;
    }> = [];

    const mapTranslations = (
      trRows: Array<{
        entry_id: number;
        locale: string;
        title: string;
        render_version: number;
        render_mode: string;
      }>,
    ) => {
      const trMap = new Map<number, AdminEntryListItemDTO["translations"]>();
      for (const tr of trRows) {
        const list = trMap.get(tr.entry_id) ?? [];
        list.push({
          locale: tr.locale as SupportedLocale,
          title: tr.title,
          renderVersion: tr.render_version,
          renderMode: tr.render_mode as AdminEntryListItemDTO["translations"][number]["renderMode"],
        });
        trMap.set(tr.entry_id, list);
      }
      return trMap;
    };

    const buildItems = (
      rows: Array<TableRow<"entries"> & { author_name: string | null }>,
      trMap?: Map<number, AdminEntryListItemDTO["translations"]>,
    ): AdminEntryListItemDTO[] =>
      rows.map((row) => ({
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
        authorName: row.author_name ?? "Unknown",
        translations: trMap?.get(row.id) ?? [],
        tagSlugs: [],
      }));

    type HydrateApplier = (
      results: ReadonlyArray<{ results?: unknown[] }>,
      offset: number,
      entries: Array<Record<string, unknown>>,
    ) => number;

    if (pagination === null) {
      const batchStmts: D1PreparedStatement[] = [
        db
          .prepare(
            `SELECT e.*, u.display_name AS author_name FROM entries e LEFT JOIN users u ON e.author_id = u.id ${whereClause}ORDER BY e.pinned DESC, e.updated_at DESC, e.id DESC`,
          )
          .bind(...args),
        db
          .prepare(
            `SELECT t.entry_id, t.locale, t.title, t.render_version, t.render_mode FROM entry_translations t INNER JOIN entries e ON t.entry_id = e.id ${whereClause}ORDER BY t.sort_order ASC, t.id ASC`,
          )
          .bind(...args),
      ];
      const applyResults: HydrateApplier[] = [];
      if (host) {
        await host.kernel.events.serial("entry:hydrate-batch-plan", {
          db: db as unknown as RinD1Database,
          whereClause,
          whereArgs: args,
          statements: batchStmts,
          applyResults,
        });
      }

      const batchResults = await db.batch(batchStmts);
      entryRows = (batchResults[0]?.results ?? []) as Array<
        TableRow<"entries"> & { author_name: string | null }
      >;
      if (entryRows.length === 0) {
        return c.json({ items: [] as AdminEntryListItemDTO[], total: 0 });
      }

      total = entryRows.length;
      translationRows = (batchResults[1]?.results ?? []) as typeof translationRows;
      const items = buildItems(entryRows, mapTranslations(translationRows));
      if (applyResults.length > 0) {
        let offset = 2;
        for (const fn of applyResults) {
          offset += fn(batchResults, offset, items as unknown as Array<Record<string, unknown>>);
        }
      }
      return c.json({ items, total });
    }

    const [countRes, entryBatchRes] = await db.batch([
      db.prepare(`SELECT COUNT(*) AS total FROM entries e ${whereClause}`).bind(...args),
      db
        .prepare(
          `SELECT e.*, u.display_name AS author_name FROM entries e LEFT JOIN users u ON e.author_id = u.id ${whereClause}ORDER BY e.pinned DESC, e.updated_at DESC, e.id DESC LIMIT ? OFFSET ?`,
        )
        .bind(...args, pagination.limit, pagination.offset),
    ]);

    total = Number((countRes?.results?.[0] as { total?: number } | undefined)?.total ?? 0);
    entryRows = (entryBatchRes?.results ?? []) as Array<
      TableRow<"entries"> & { author_name: string | null }
    >;
    if (entryRows.length === 0) {
      return c.json({ items: [] as AdminEntryListItemDTO[], total });
    }

    const entryIds = entryRows.map((r) => r.id);
    const items = buildItems(entryRows);
    const placeholders = entryIds.map(() => "?").join(", ");

    const secondStmts: D1PreparedStatement[] = [
      db
        .prepare(
          `SELECT t.entry_id, t.locale, t.title, t.render_version, t.render_mode FROM entry_translations t WHERE t.entry_id IN (${placeholders}) ORDER BY t.sort_order ASC, t.id ASC`,
        )
        .bind(...entryIds),
    ];
    const secondAppliers: HydrateApplier[] = [];
    if (host) {
      await host.kernel.events.serial("entry:hydrate-batch-plan", {
        db: db as unknown as RinD1Database,
        entryIds,
        statements: secondStmts,
        applyResults: secondAppliers,
      });
    }

    const secondResults = await db.batch(secondStmts);
    const trBatchRes = secondResults[0]!;
    if (secondAppliers.length > 0) {
      let offset = 1;
      for (const fn of secondAppliers) {
        offset += fn(secondResults, offset, items as unknown as Array<Record<string, unknown>>);
      }
    }

    const trMap = mapTranslations((trBatchRes.results ?? []) as typeof translationRows);
    for (const item of items) {
      item.translations = trMap.get(item.id) ?? [];
    }

    return c.json({ items, total });
  });

  app.lazy("/stale-renders", () =>
    import("./entries-batch.ts").then((m) => m.createStaleRendersRouter()),
  );
  app.lazy("/translate-batch", () =>
    import("./entries-batch.ts").then((m) => m.createTranslateBatchRouter()),
  );
  app.lazy("/batch", () => import("./entries-bulk.ts").then((m) => m.createEntryBulkRouter()));
  app.patch("/:id/translations/:locale/render", async (c) =>
    (await import("./entries-batch.ts")).handlePatchTranslationRender(c),
  );

  app.get("/:id", async (c) => {
    const user = c.get("user")!;
    const id = parseIdParam(c, "id", "entries.invalidId");

    const db = c.get("db");
    const host = c.get("pluginHost");
    const includeRenderedHtml = c.req.query("includeRenderedHtml") !== "0";
    const trCols = includeRenderedHtml
      ? "*"
      : "id, entry_id, locale, title, summary, ai_summary, content_md, toc_json, features_json, render_version, render_mode, sort_order, updated_at";
    const batchStmts: D1PreparedStatement[] = [
      db.prepare("SELECT * FROM entries WHERE id = ? LIMIT 1").bind(id),
      db
        .prepare(
          `SELECT ${trCols} FROM entry_translations WHERE entry_id = ? ORDER BY sort_order ASC, id ASC`,
        )
        .bind(id),
    ];
    const applyResults: Array<
      (
        results: ReadonlyArray<{ results?: unknown[] }>,
        offset: number,
        entries: Array<Record<string, unknown>>,
      ) => number
    > = [];
    if (host) {
      await host.kernel.events.serial("entry:hydrate-batch-plan", {
        db: db as unknown as RinD1Database,
        entryIds: [id],
        statements: batchStmts,
        applyResults,
      });
    }
    const batchResults = await db.batch(batchStmts);
    const entryBatchRes = batchResults[0];
    const trBatchRes = batchResults[1];

    const entryRow = (entryBatchRes?.results?.[0] ?? null) as TableRow<"entries"> | null;
    if (!entryRow) {
      throw new AppError("NOT_FOUND", 404, "entries.notFound");
    }
    if (!canManageEntry(user, entryRow.author_id)) {
      throw new AppError("FORBIDDEN", 403, "entries.noViewPermission");
    }

    const translationRows = (trBatchRes?.results ?? []) as TableRow<"entry_translations">[];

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
      tagSlugs: [],
      translations: translationRows.map((tr) => ({
        id: tr.id,
        locale: tr.locale as SupportedLocale,
        title: tr.title,
        summary: tr.summary,
        aiSummary: tr.ai_summary,
        contentMd: tr.content_md,
        renderedHtml: includeRenderedHtml ? tr.rendered_html : "",
        toc: safeJsonParse<TocItem[]>(tr.toc_json, []),
        features: safeJsonParse<EntryFeatures>(tr.features_json, defaultFeatures),
        renderVersion: tr.render_version,
        renderMode: tr.render_mode as AdminEntryDetailDTO["translations"][number]["renderMode"],
      })),
    };

    if (applyResults.length > 0) {
      let offset = 2;
      const target = [detail as unknown as Record<string, unknown>];
      for (const fn of applyResults) {
        offset += fn(batchResults, offset, target);
      }
    }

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

    const nowIso = new Date().toISOString();
    const publishedAt =
      input.status === "published" ? (input.publishedAt ?? nowIso) : input.publishedAt;

    let created: TableRow<"entries">;
    try {
      created = await insertRow(db, "entries", {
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
    } catch (err) {
      if (rawSlug && isUniqueSlugError(err)) {
        throw new AppError("CONFLICT", 409, "entries.slugExists", {
          params: { slug: rawSlug },
        });
      }
      throw err;
    }

    const writeStmts: D1PreparedStatement[] = [];
    if (!rawSlug) {
      const idStr = String(created.id);
      writeStmts.push(
        db
          .prepare(
            "UPDATE entries SET slug = CASE WHEN EXISTS(SELECT 1 FROM entries WHERE slug = ? AND id != ?) THEN 'post-' || ? ELSE ? END WHERE id = ? RETURNING slug",
          )
          .bind(idStr, created.id, idStr, idStr, created.id),
      );
    }

    const host = c.get("pluginHost");
    const markdownHooks = host?.kernel.service("markdown")?.getHooks();
    const hasQueue = Boolean(resolveTaskQueue(c.env));
    const compileTasks: Array<{ type: string; data: Record<string, unknown> }> = [];
    const defaultFeaturesJson = JSON.stringify({
      hasCode: false,
      hasMath: false,
      hasMermaid: false,
      hasImages: false,
    });

    if (hasQueue) {
      for (const [sortOrder, tr] of input.translations.entries()) {
        writeStmts.push(
          prepInsert(db, "entry_translations", {
            entry_id: created.id,
            locale: tr.locale,
            title: tr.title,
            summary: tr.summary,
            ai_summary: tr.aiSummary?.trim() || null,
            content_md: tr.contentMd,
            rendered_html: "",
            toc_json: "[]",
            features_json: defaultFeaturesJson,
            render_version: 0,
            render_mode: "edge-fallback",
            plain_text: "",
            sort_order: sortOrder,
            updated_at: nowIso,
          }),
        );
        const incomingHtml = tr.renderedHtml?.trim() ?? "";
        compileTasks.push({
          type: COMPILE_TRANSLATION_TASK,
          data: {
            entryId: created.id,
            locale: tr.locale,
            ...(incomingHtml && incomingHtml.length <= MAX_INLINE_QUEUE_HTML_BYTES
              ? {
                  renderedHtml: tr.renderedHtml,
                  toc: tr.toc,
                  features: tr.features,
                  renderVersion: tr.renderVersion,
                  renderMode: tr.renderMode,
                }
              : {}),
          },
        });
      }
    } else {
      const { compileTranslation } = await import("@openrin/server/entry-writer");
      for (const [sortOrder, tr] of input.translations.entries()) {
        const compiled = compileTranslation(tr, markdownHooks);
        writeStmts.push(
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
      }
    }

    if (host) {
      await host.kernel.events.serial("entry:write-batch", {
        db: db as unknown as RinD1Database,
        entryId: created.id,
        isNew: true,
        body: input as unknown as Record<string, unknown>,
        nowIso,
        statements: writeStmts,
      });
    }
    writeStmts.push(prepareCacheEpochBumpStatement(db, nowIso));

    const batchResults = await db.batch(writeStmts);
    const finalSlug = rawSlug
      ? rawSlug
      : (((batchResults[0]?.results?.[0] as { slug?: string } | undefined)?.slug ??
          String(created.id)) as string);
    const cacheEpoch = parseCacheEpochFromBatchResult(
      batchResults[batchResults.length - 1] as D1Result<{ value_json?: string }>,
    );

    if (compileTasks.length > 0) {
      const { enqueueOrRunTaskBatch } = await import("@openrin/server/task-queue");
      await enqueueOrRunTaskBatch(c.env, c.executionCtx, compileTasks, async (tasks) => {
        for (const t of tasks) {
          await compileEntryTranslationTask(db, t.data, markdownHooks);
        }
      });
    }

    const refTexts: Array<string | null | undefined> = [input.coverImage];
    for (const tr of input.translations) {
      refTexts.push(tr.contentMd || tr.renderedHtml);
    }
    const refLabel = input.translations.find((t) => t.title.trim())?.title.trim() || finalSlug;
    const { syncMediaReferencesSafe } = await import("@openrin/server/media-usage");
    await syncMediaReferencesSafe(c.get("rawDb"), "entry", created.id, refLabel, refTexts);

    if (host) {
      await host.kernel.events.parallel("entry:after-create", {
        db: db as unknown as RinD1Database,
        entryId: created.id,
        slug: finalSlug,
        type: created.type,
        status: created.status,
      });
      if (created.status === "published") {
        await host.kernel.events.parallel("entry:after-publish", {
          db: db as unknown as RinD1Database,
          env: c.env as unknown as Record<string, unknown>,
          entryId: created.id,
          slug: finalSlug,
          type: created.type,
        });
      }
    }

    c.header("X-Rin-Cache-Scope", created.status === "published" ? `entry:${created.id}` : "none");
    return c.json({ id: created.id, slug: finalSlug, type: created.type, cacheEpoch }, 201);
  });

  app.put("/:id", validateJson(UpsertEntrySchema, "entries.invalidUpdatePayload"), async (c) => {
    const user = c.get("user")!;
    const id = parseIdParam(c, "id", "entries.invalidId");

    const db = c.get("db");
    const input = c.req.valid<InferOutput<typeof UpsertEntrySchema>>("json");
    const rawSlug = input.slug?.trim() ?? "";
    const idSlug = String(id);

    const preStmts: D1PreparedStatement[] = [
      db
        .prepare(
          "SELECT id, slug, type, author_id, published_at, status FROM entries WHERE id = ? LIMIT 1",
        )
        .bind(id),
      db
        .prepare(
          "SELECT locale, content_md, rendered_html, toc_json, features_json, render_version, render_mode, plain_text, ai_summary FROM entry_translations WHERE entry_id = ?",
        )
        .bind(id),
    ];
    if (!rawSlug) {
      preStmts.push(
        db
          .prepare("SELECT 1 AS taken FROM entries WHERE slug = ? AND id != ? LIMIT 1")
          .bind(idSlug, id),
      );
    }

    const preResults = await db.batch(preStmts);
    const existing = (preResults[0]?.results?.[0] ?? null) as {
      id: number;
      slug: string;
      type: string;
      author_id: number;
      published_at: string | null;
      status: string;
    } | null;
    if (!existing) {
      throw new AppError("NOT_FOUND", 404, "entries.notFound");
    }
    if (!canManageEntry(user, existing.author_id)) {
      throw new AppError("FORBIDDEN", 403, "entries.notOwner");
    }

    const idTaken = Boolean(preResults[2]?.results?.[0]);
    const nextSlug = rawSlug
      ? rawSlug
      : existing.slug === idSlug
        ? idSlug
        : idTaken
          ? `post-${id}`
          : idSlug;

    const prevTranslations = (preResults[1]?.results ?? []) as Array<{
      locale: string;
      content_md: string;
      rendered_html: string;
      toc_json: string;
      features_json: string;
      render_version: number;
      render_mode: string;
      plain_text: string;
      ai_summary: string | null;
    }>;
    const prevByLocale = new Map(prevTranslations.map((t) => [t.locale, t]));

    const nowIso = new Date().toISOString();
    const publishedAt =
      input.status === "published"
        ? (input.publishedAt ?? existing.published_at ?? nowIso)
        : (input.publishedAt ?? existing.published_at);

    const writeStmts: D1PreparedStatement[] = [
      prepUpdate(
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
      ),
      prepDelete(db, "entry_translations", { entry_id: id }),
    ];

    const host = c.get("pluginHost");
    const markdownHooks = host?.kernel.service("markdown")?.getHooks();
    const hasQueue = Boolean(resolveTaskQueue(c.env));
    const compileTasks: Array<{ type: string; data: Record<string, unknown> }> = [];
    const defaultFeaturesJson = JSON.stringify({
      hasCode: false,
      hasMath: false,
      hasMermaid: false,
      hasImages: false,
    });
    let compileTranslationFn:
      | typeof import("@openrin/server/entry-writer").compileTranslation
      | undefined;

    for (const [sortOrder, tr] of input.translations.entries()) {
      const prev = prevByLocale.get(tr.locale);
      const aiSummary =
        tr.aiSummary !== undefined ? tr.aiSummary?.trim() || null : (prev?.ai_summary ?? null);
      const incomingHtml = tr.renderedHtml?.trim() ?? "";
      const isUnchanged = Boolean(
        prev &&
          tr.contentMd === prev.content_md &&
          (!incomingHtml || incomingHtml === prev.rendered_html),
      );

      if (isUnchanged && prev) {
        writeStmts.push(
          prepInsert(db, "entry_translations", {
            entry_id: id,
            locale: tr.locale,
            title: tr.title,
            summary: tr.summary,
            ai_summary: aiSummary,
            content_md: tr.contentMd,
            rendered_html: prev.rendered_html,
            toc_json: prev.toc_json,
            features_json: prev.features_json,
            render_version: prev.render_version,
            render_mode: prev.render_mode,
            plain_text: prev.plain_text,
            sort_order: sortOrder,
            updated_at: nowIso,
          }),
        );
      } else if (hasQueue) {
        writeStmts.push(
          prepInsert(db, "entry_translations", {
            entry_id: id,
            locale: tr.locale,
            title: tr.title,
            summary: tr.summary,
            ai_summary: aiSummary,
            content_md: tr.contentMd,
            rendered_html: prev?.rendered_html ?? "",
            toc_json: prev?.toc_json ?? "[]",
            features_json: prev?.features_json ?? defaultFeaturesJson,
            render_version: 0,
            render_mode: prev?.render_mode ?? "edge-fallback",
            plain_text: prev?.plain_text ?? "",
            sort_order: sortOrder,
            updated_at: nowIso,
          }),
        );
        compileTasks.push({
          type: COMPILE_TRANSLATION_TASK,
          data: {
            entryId: id,
            locale: tr.locale,
            ...(incomingHtml && incomingHtml.length <= MAX_INLINE_QUEUE_HTML_BYTES
              ? {
                  renderedHtml: tr.renderedHtml,
                  toc: tr.toc,
                  features: tr.features,
                  renderVersion: tr.renderVersion,
                  renderMode: tr.renderMode,
                }
              : {}),
          },
        });
      } else {
        if (!compileTranslationFn) {
          compileTranslationFn = (await import("@openrin/server/entry-writer")).compileTranslation;
        }
        const compiled = compileTranslationFn(tr, markdownHooks);
        writeStmts.push(
          prepInsert(db, "entry_translations", {
            entry_id: id,
            locale: tr.locale,
            title: tr.title,
            summary: tr.summary,
            ai_summary: aiSummary,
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
      }
    }

    if (host) {
      await host.kernel.events.serial("entry:write-batch", {
        db: db as unknown as RinD1Database,
        entryId: id,
        isNew: false,
        body: input as unknown as Record<string, unknown>,
        nowIso,
        statements: writeStmts,
      });
    }
    writeStmts.push(prepareCacheEpochBumpStatement(db, nowIso));

    let batchResults: D1Result[];
    try {
      batchResults = await db.batch(writeStmts);
    } catch (err) {
      if (isUniqueSlugError(err)) {
        throw new AppError("CONFLICT", 409, "entries.slugExists", {
          params: { slug: nextSlug },
        });
      }
      throw err;
    }

    const cacheEpoch = parseCacheEpochFromBatchResult(
      batchResults[batchResults.length - 1] as D1Result<{ value_json?: string }>,
    );

    if (compileTasks.length > 0) {
      const { enqueueOrRunTaskBatch } = await import("@openrin/server/task-queue");
      await enqueueOrRunTaskBatch(c.env, c.executionCtx, compileTasks, async (tasks) => {
        for (const t of tasks) {
          await compileEntryTranslationTask(db, t.data, markdownHooks);
        }
      });
    }

    const refTexts: Array<string | null | undefined> = [input.coverImage];
    for (const tr of input.translations) {
      refTexts.push(tr.contentMd || tr.renderedHtml);
    }
    const refLabel = input.translations.find((t) => t.title.trim())?.title.trim() || nextSlug;
    const { syncMediaReferencesSafe } = await import("@openrin/server/media-usage");
    await syncMediaReferencesSafe(c.get("rawDb"), "entry", id, refLabel, refTexts);

    if (host) {
      await host.kernel.events.parallel("entry:after-update", {
        db: db as unknown as RinD1Database,
        entryId: id,
        slug: nextSlug,
        type: input.type,
        status: input.status,
      });
      if (input.status === "published" && existing.status !== "published") {
        await host.kernel.events.parallel("entry:after-publish", {
          db: db as unknown as RinD1Database,
          env: c.env as unknown as Record<string, unknown>,
          entryId: id,
          slug: nextSlug,
          type: input.type,
        });
      }
    }

    c.header(
      "X-Rin-Cache-Scope",
      input.status === "published" || existing.status === "published" ? `entry:${id}` : "none",
    );
    return c.json({
      id,
      slug: nextSlug,
      type: input.type,
      previousType: existing.type,
      cacheEpoch,
    });
  });

  app.delete("/:id", async (c) => {
    const user = c.get("user")!;
    const id = parseIdParam(c, "id", "entries.invalidId");

    const db = c.get("db");
    const existing = await findOne(db, "entries", { id });
    if (!existing) {
      throw new AppError("NOT_FOUND", 404, "entries.notFound");
    }
    if (!canManageEntry(user, existing.author_id)) {
      throw new AppError("FORBIDDEN", 403, "entries.notOwner");
    }

    const results = await db.batch([
      prepDelete(db, "entries", { id }),
      prepareCacheEpochBumpStatement(db),
    ]);
    const cacheEpoch = parseCacheEpochFromBatchResult(
      results[1] as D1Result<{ value_json?: string }>,
    );

    const { syncMediaReferencesSafe } = await import("@openrin/server/media-usage");
    await syncMediaReferencesSafe(c.get("rawDb"), "entry", id, "", []);

    const host = c.get("pluginHost");
    if (host) {
      await host.kernel.events.parallel("entry:after-delete", {
        db: db as unknown as RinD1Database,
        entryId: id,
      });
    }

    c.header("X-Rin-Cache-Scope", existing.status === "published" ? `entry:${id}` : "none");
    return c.json({ ok: true, type: existing.type, cacheEpoch });
  });

  app.post("/:id/ai-summary", async (c) => {
    const host = c.get("pluginHost");
    if (host && !(await host.isPluginEnabled("ai-summary", c.env, c.get("db")))) {
      throw new AppError("MODULE_DISABLED", 403, "common.moduleDisabled", {
        params: { featureId: "ai-summary" },
      });
    }
    const user = c.get("user")!;
    const id = parseIdParam(c, "id", "entries.invalidId");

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

    if (resolveTaskQueue(c.env) && !override) {
      const { enqueueOrRunTask } = await import("@openrin/server/task-queue");
      await enqueueOrRunTask(
        c.env,
        c.executionCtx,
        { type: "ai-summary", data: { entryId: id, locale } },
        async () => {
          const { generateAiSummaryForEntry } = await import("@openrin/server/ai-summary");
          await generateAiSummaryForEntry(db, id, locale, undefined, "en", c.env);
        },
      );
      return c.json({ ok: true, queued: true });
    }

    const { generateAiSummaryForEntry } = await import("@openrin/server/ai-summary");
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
