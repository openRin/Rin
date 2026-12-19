import { canManageEntry } from "@openrin/blog-core";
import type { AdminEntryDetailDTO, AdminEntryListItemDTO } from "@openrin/blog-core/contracts";
import { isMissingPinnedAtColumnError } from "@openrin/blog-core/fast-reader";
import type { EntryFeatures, RinD1Database, SupportedLocale, TocItem } from "@openrin/contracts";
import type { Router } from "@openrin/contracts/router";
import { hasPermission } from "@openrin/core";
import { batchStatements, chunkArray, type TableRow } from "@openrin/db";
import type { ServerEnv } from "@openrin/server";
import { AppError } from "@openrin/server/errors";
import { parseIdParam, parseOptionalPagination, safeJsonParse } from "@openrin/server/utils";

type HydrateApplier = (
  results: ReadonlyArray<{ results?: unknown[] }>,
  offset: number,
  entries: Array<Record<string, unknown>>,
) => number;

type TranslationSummaryRow = {
  entry_id: number;
  locale: string;
  title: string;
  render_version: number;
  render_mode: string;
};

function mapTranslations(trRows: readonly TranslationSummaryRow[]) {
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
}

function buildItems(
  rows: ReadonlyArray<TableRow<"entries"> & { author_name: string | null }>,
  trMap?: Map<number, AdminEntryListItemDTO["translations"]>,
): AdminEntryListItemDTO[] {
  return rows.map((row) => ({
    id: row.id,
    slug: row.slug,
    type: row.type as AdminEntryListItemDTO["type"],
    status: row.status as AdminEntryListItemDTO["status"],
    pinned: Boolean(row.pinned),
    listed: Boolean(row.listed),
    hasPassword: Boolean(row.password_hash),
    passwordHint: row.password_hint ?? null,
    coverImage: row.cover_image,
    publishedAt: row.published_at,
    updatedAt: row.updated_at,
    authorId: row.author_id,
    authorName: row.author_name ?? "Unknown",
    translations: trMap?.get(row.id) ?? [],
    tagSlugs: [],
  }));
}

export function registerEntryListRoutes(app: Router<ServerEnv>): void {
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

    if (pagination === null) {
      const buildUnpaginated = (includePinnedAt: boolean): D1PreparedStatement[] => {
        const order = includePinnedAt
          ? "ORDER BY e.pinned DESC, COALESCE(e.pinned_at, e.updated_at) DESC, e.updated_at DESC, e.id DESC"
          : "ORDER BY e.pinned DESC, e.updated_at DESC, e.id DESC";
        return [
          db
            .prepare(
              `SELECT e.*, u.display_name AS author_name FROM entries e LEFT JOIN users u ON e.author_id = u.id ${whereClause}${order}`,
            )
            .bind(...args),
          db
            .prepare(
              `SELECT t.entry_id, t.locale, t.title, t.render_version, t.render_mode FROM entry_translations t INNER JOIN entries e ON t.entry_id = e.id ${whereClause}ORDER BY t.sort_order ASC, t.id ASC`,
            )
            .bind(...args),
        ];
      };
      const batchStmts = buildUnpaginated(true);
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

      let batchResults: D1Result<unknown>[];
      try {
        batchResults = await db.batch(batchStmts);
      } catch (err) {
        if (!isMissingPinnedAtColumnError(err)) throw err;
        batchStmts[0] = buildUnpaginated(false)[0]!;
        batchResults = await db.batch(batchStmts);
      }
      const entryRows = (batchResults[0]?.results ?? []) as Array<
        TableRow<"entries"> & { author_name: string | null }
      >;
      if (entryRows.length === 0) {
        return c.json({ items: [] as AdminEntryListItemDTO[], total: 0 });
      }

      const translationRows = (batchResults[1]?.results ?? []) as TranslationSummaryRow[];
      const items = buildItems(entryRows, mapTranslations(translationRows));
      if (applyResults.length > 0) {
        let offset = 2;
        for (const fn of applyResults) {
          offset += fn(batchResults, offset, items as unknown as Array<Record<string, unknown>>);
        }
      }
      return c.json({ items, total: entryRows.length });
    }

    const buildPaginated = (includePinnedAt: boolean) => {
      const order = includePinnedAt
        ? "ORDER BY e.pinned DESC, COALESCE(e.pinned_at, e.updated_at) DESC, e.updated_at DESC, e.id DESC"
        : "ORDER BY e.pinned DESC, e.updated_at DESC, e.id DESC";
      return [
        db.prepare(`SELECT COUNT(*) AS total FROM entries e ${whereClause}`).bind(...args),
        db
          .prepare(
            `SELECT e.*, u.display_name AS author_name FROM entries e LEFT JOIN users u ON e.author_id = u.id ${whereClause}${order} LIMIT ? OFFSET ?`,
          )
          .bind(...args, pagination.limit, pagination.offset),
      ];
    };
    let paginatedResults: D1Result<unknown>[];
    try {
      paginatedResults = await db.batch(buildPaginated(true));
    } catch (err) {
      if (!isMissingPinnedAtColumnError(err)) throw err;
      paginatedResults = await db.batch(buildPaginated(false));
    }
    const [countRes, entryBatchRes] = paginatedResults;

    const total = Number((countRes?.results?.[0] as { total?: number } | undefined)?.total ?? 0);
    const entryRows = (entryBatchRes?.results ?? []) as Array<
      TableRow<"entries"> & { author_name: string | null }
    >;
    if (entryRows.length === 0) {
      return c.json({ items: [] as AdminEntryListItemDTO[], total });
    }

    const entryIds = entryRows.map((r) => r.id);
    const items = buildItems(entryRows);
    const idChunks = chunkArray(entryIds, 80);

    const secondStmts: D1PreparedStatement[] = idChunks.map((chunk) => {
      const placeholders = chunk.map(() => "?").join(", ");
      return db
        .prepare(
          `SELECT t.entry_id, t.locale, t.title, t.render_version, t.render_mode FROM entry_translations t WHERE t.entry_id IN (${placeholders}) ORDER BY t.sort_order ASC, t.id ASC`,
        )
        .bind(...chunk);
    });
    const secondAppliers: HydrateApplier[] = [];
    if (host) {
      await host.kernel.events.serial("entry:hydrate-batch-plan", {
        db: db as unknown as RinD1Database,
        entryIds,
        statements: secondStmts,
        applyResults: secondAppliers,
      });
    }

    const secondResults = await batchStatements(db, secondStmts, 50);
    const trRows: TranslationSummaryRow[] = [];
    for (let i = 0; i < idChunks.length; i++) {
      for (const row of (secondResults[i]?.results ?? []) as TranslationSummaryRow[]) {
        trRows.push(row);
      }
    }
    if (secondAppliers.length > 0) {
      let offset = idChunks.length;
      for (const fn of secondAppliers) {
        offset += fn(secondResults, offset, items as unknown as Array<Record<string, unknown>>);
      }
    }

    const trMap = mapTranslations(trRows);
    for (const item of items) {
      item.translations = trMap.get(item.id) ?? [];
    }
    return c.json({ items, total });
  });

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
    const applyResults: HydrateApplier[] = [];
    if (host) {
      await host.kernel.events.serial("entry:hydrate-batch-plan", {
        db: db as unknown as RinD1Database,
        entryIds: [id],
        statements: batchStmts,
        applyResults,
      });
    }
    const batchResults = await db.batch(batchStmts);
    const entryRow = (batchResults[0]?.results?.[0] ?? null) as TableRow<"entries"> | null;
    if (!entryRow) {
      throw new AppError("NOT_FOUND", 404, "entries.notFound");
    }
    if (!canManageEntry(user, entryRow.author_id)) {
      throw new AppError("FORBIDDEN", 403, "entries.noViewPermission");
    }

    const translationRows = (batchResults[1]?.results ?? []) as TableRow<"entry_translations">[];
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
      hasPassword: Boolean(entryRow.password_hash),
      passwordHint: entryRow.password_hint ?? null,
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
}
