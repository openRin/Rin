import { canManageEntry } from "@openrin/blog-core";
import type {
  AdminEntryDetailDTO,
  AdminEntryListItemDTO,
  AdminEntrySort,
} from "@openrin/blog-core/contracts";
import type { EntryFeatures, RinD1Database, SupportedLocale, TocItem } from "@openrin/contracts";
import type { Router } from "@openrin/contracts/router";
import { hasPermission } from "@openrin/core";
import { batchStatements, type TableRow } from "@openrin/db";
import type { ServerEnv } from "@openrin/server";
import { AppError } from "@openrin/server/errors";
import { parseIdParam, parseOptionalPagination, safeJsonParse } from "@openrin/server/utils";
import {
  applyHydrateAppliers,
  ENTRY_TRANSLATION_SUMMARY_COLS,
  type HydrateApplier,
  mapEntryBaseFields,
  runWithPinnedAtFallback,
} from "./entries-shared.ts";

type TranslationSummaryRow = {
  entry_id: number;
  locale: string;
  title: string;
  render_version: number;
  render_mode: string;
};

type EntryWithAuthor = TableRow<"entries"> & {
  author_name: string | null;
  _translations_json?: string;
};

const DEFAULT_FEATURES: EntryFeatures = {
  hasCode: false,
  hasMath: false,
  hasMermaid: false,
  hasImages: false,
};

function parseAdminEntrySort(raw: string | undefined): AdminEntrySort {
  if (raw === "created" || raw === "published") return raw;
  return "updated";
}

function orderByPinned(includePinnedAt: boolean, sort: AdminEntrySort = "updated"): string {
  const prefix = includePinnedAt
    ? "ORDER BY e.pinned DESC, e.pinned_at DESC, "
    : "ORDER BY e.pinned DESC, ";
  if (sort === "created") return `${prefix}e.created_at DESC, e.id DESC`;
  if (sort === "published")
    return `${prefix}COALESCE(e.published_at, e.created_at) DESC, e.id DESC`;
  return `${prefix}e.updated_at DESC, e.id DESC`;
}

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
  rows: readonly EntryWithAuthor[],
  trMap?: Map<number, AdminEntryListItemDTO["translations"]>,
): AdminEntryListItemDTO[] {
  return rows.map((row) => ({
    ...mapEntryBaseFields(row),
    authorName: row.author_name ?? "Unknown",
    translations: trMap?.get(row.id) ?? [],
  }));
}

export function registerEntryListRoutes(app: Router<ServerEnv>): void {
  app.get("/", async (c) => {
    const user = c.get("user")!;
    const canManageAny = hasPermission(user.role, "entries:manage:any");
    if (!canManageAny && !hasPermission(user.role, "entries:manage:own")) {
      throw new AppError("FORBIDDEN", 403, "entries.insufficientListPermission");
    }

    const db = c.get("db");
    const typeFilter = c.req.query("type");
    const statusFilter = c.req.query("status");
    const sort = parseAdminEntrySort(c.req.query("sort"));
    const conditions: string[] = [];
    const args: unknown[] = [];
    if (typeFilter === "post" || typeFilter === "page") {
      conditions.push("e.type = ?");
      args.push(typeFilter);
    }
    if (statusFilter === "draft" || statusFilter === "published" || statusFilter === "archived") {
      conditions.push("e.status = ?");
      args.push(statusFilter);
    }
    if (!canManageAny) {
      conditions.push("e.author_id = ?");
      args.push(user.id);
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
    const selectEntries = (includePinnedAt: boolean, suffix = "") =>
      `SELECT e.*, u.display_name AS author_name FROM entries e LEFT JOIN users u ON e.author_id = u.id ${whereClause}${orderByPinned(includePinnedAt, sort)}${suffix}`;
    const pagination = parseOptionalPagination(c, { defaultLimit: 20, maxLimit: 100 });

    if (pagination === null) {
      const batchStmts: D1PreparedStatement[] = [
        db.prepare(selectEntries(true)).bind(...args),
        db
          .prepare(
            `SELECT ${ENTRY_TRANSLATION_SUMMARY_COLS} FROM entry_translations t INNER JOIN entries e ON t.entry_id = e.id ${whereClause}ORDER BY t.sort_order ASC, t.id ASC`,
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

      const batchResults = await runWithPinnedAtFallback((includePinnedAt) => {
        if (!includePinnedAt) {
          batchStmts[0] = db.prepare(selectEntries(false)).bind(...args);
        }
        return db.batch(batchStmts);
      });
      const entryRows = (batchResults[0]?.results ?? []) as EntryWithAuthor[];
      if (entryRows.length === 0) {
        return c.json({ items: [] as AdminEntryListItemDTO[], total: 0 });
      }

      const items = buildItems(
        entryRows,
        mapTranslations((batchResults[1]?.results ?? []) as TranslationSummaryRow[]),
      );
      if (applyResults.length > 0) {
        applyHydrateAppliers(
          batchResults,
          2,
          items as unknown as Array<Record<string, unknown>>,
          applyResults,
        );
      }
      return c.json({ items, total: entryRows.length });
    }

    const paginatedTrJsonExpr =
      "COALESCE((SELECT json_group_array(json_object('entry_id', t.entry_id, 'locale', t.locale, 'title', t.title, 'render_version', t.render_version, 'render_mode', t.render_mode, 'sort_order', t.sort_order, 'id', t.id)) FROM entry_translations t WHERE t.entry_id = e.id), '[]') AS _translations_json";
    const selectEntriesWithTr = (includePinnedAt: boolean, suffix = "") =>
      `SELECT e.*, u.display_name AS author_name, ${paginatedTrJsonExpr} FROM entries e LEFT JOIN users u ON e.author_id = u.id ${whereClause}${orderByPinned(includePinnedAt, sort)}${suffix}`;

    const paginatedResults = await runWithPinnedAtFallback((includePinnedAt) =>
      db.batch([
        db.prepare(`SELECT COUNT(*) AS total FROM entries e ${whereClause}`).bind(...args),
        db
          .prepare(selectEntriesWithTr(includePinnedAt, " LIMIT ? OFFSET ?"))
          .bind(...args, pagination.limit, pagination.offset),
      ]),
    );
    const [countRes, entryBatchRes] = paginatedResults;
    const total = Number((countRes?.results?.[0] as { total?: number } | undefined)?.total ?? 0);
    const entryRows = (entryBatchRes?.results ?? []) as EntryWithAuthor[];
    if (entryRows.length === 0) {
      return c.json({ items: [] as AdminEntryListItemDTO[], total });
    }

    const entryIds = entryRows.map((r) => r.id);
    const trMap = new Map<number, AdminEntryListItemDTO["translations"]>();
    for (const row of entryRows) {
      const embedded = safeJsonParse<
        Array<TranslationSummaryRow & { sort_order?: number; id?: number }>
      >(row._translations_json, []);
      if (embedded.length > 1) {
        embedded.sort((a, b) => {
          const orderDiff = Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0);
          if (orderDiff !== 0) return orderDiff;
          return Number(a.id ?? 0) - Number(b.id ?? 0);
        });
      }
      trMap.set(
        row.id,
        embedded.map((tr) => ({
          locale: tr.locale as SupportedLocale,
          title: tr.title,
          renderVersion: tr.render_version,
          renderMode: tr.render_mode as AdminEntryListItemDTO["translations"][number]["renderMode"],
        })),
      );
    }
    const items = buildItems(entryRows, trMap);

    const secondStmts: D1PreparedStatement[] = [];
    const secondAppliers: HydrateApplier[] = [];
    if (host) {
      await host.kernel.events.serial("entry:hydrate-batch-plan", {
        db: db as unknown as RinD1Database,
        entryIds,
        statements: secondStmts,
        applyResults: secondAppliers,
      });
    }

    if (secondStmts.length > 0 && secondAppliers.length > 0) {
      const secondResults = await batchStatements(db, secondStmts, 50);
      applyHydrateAppliers(
        secondResults,
        0,
        items as unknown as Array<Record<string, unknown>>,
        secondAppliers,
      );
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
      ? "id, entry_id, locale, title, summary, ai_summary, content_md, rendered_html, toc_json, features_json, render_version, render_mode, sort_order, updated_at"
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
    const detail: AdminEntryDetailDTO = {
      ...mapEntryBaseFields(entryRow),
      translations: translationRows.map((tr) => ({
        id: tr.id,
        locale: tr.locale as SupportedLocale,
        title: tr.title,
        summary: tr.summary,
        aiSummary: tr.ai_summary,
        contentMd: tr.content_md,
        renderedHtml: includeRenderedHtml ? tr.rendered_html : "",
        toc: safeJsonParse<TocItem[]>(tr.toc_json, []),
        features: safeJsonParse<EntryFeatures>(tr.features_json, DEFAULT_FEATURES),
        renderVersion: tr.render_version,
        renderMode: tr.render_mode as AdminEntryDetailDTO["translations"][number]["renderMode"],
      })),
    };

    if (applyResults.length > 0) {
      applyHydrateAppliers(
        batchResults,
        2,
        [detail as unknown as Record<string, unknown>],
        applyResults,
      );
    }
    return c.json(detail);
  });
}
