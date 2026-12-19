import {
  type RerenderStaleEntriesInput,
  type RerenderStaleEntriesResponse,
  RerenderStaleEntriesSchema,
  type StaleRenderItemDTO,
  type StaleRendersResponse,
} from "@openrin/blog-core/contracts";
import { type SupportedLocale, v } from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import {
  hasPermission,
  parseCacheEpochFromBatchResult,
  prepareCacheEpochBumpStatement,
} from "@openrin/core";
import { prepUpdate, queryAll, sql } from "@openrin/db";
import {
  type MarkdownPluginHooks,
  RENDER_VERSION,
  renderMarkdownEdgeFallback,
} from "@openrin/markdown/edge";
import type { ServerEnv } from "@openrin/server";
import { setCacheScope } from "@openrin/server/cache-scope";
import { AppError, validationErrorResponse } from "@openrin/server/errors";

const DEFAULT_RERENDER_BATCH_SIZE = 10;
const MIN_RERENDER_BATCH_SIZE = 1;
const MAX_RERENDER_BATCH_SIZE = 25;

export function assertCanManageEntries(role: Parameters<typeof hasPermission>[0]): void {
  if (!hasPermission(role, "entries:manage:any") && !hasPermission(role, "entries:manage:own")) {
    throw new AppError("FORBIDDEN", 403, "entries.insufficientPermission");
  }
}

export function createStaleRendersRouter(
  getMarkdownHooks?: () => MarkdownPluginHooks | undefined,
): Router<ServerEnv> {
  const app = new Router<ServerEnv>();

  app.get("/", async (c) => {
    const user = c.get("user")!;
    assertCanManageEntries(user.role);

    const rawTargetVersion = Number.parseInt(c.req.query("targetVersion") ?? "", 10);
    const targetVersion =
      Number.isFinite(rawTargetVersion) && rawTargetVersion >= RENDER_VERSION
        ? Math.min(rawTargetVersion, 10000)
        : RENDER_VERSION;

    const summaryOnly = c.req.query("summaryOnly") === "1" || c.req.query("summaryOnly") === "true";
    const rawLimit = Number.parseInt(c.req.query("limit") ?? "", 10);
    const rawOffset = Number.parseInt(c.req.query("offset") ?? "", 10);
    const limit = summaryOnly
      ? Number.isFinite(rawLimit) && rawLimit > 0
        ? Math.min(rawLimit, 500)
        : null
      : Number.isFinite(rawLimit) && rawLimit > 0
        ? Math.min(rawLimit, 100)
        : 50;
    const offset = Number.isFinite(rawOffset) && rawOffset >= 0 ? rawOffset : 0;
    const limitClause = limit !== null ? sql` LIMIT ${limit} OFFSET ${offset}` : sql``;

    const db = c.get("db");
    const isAny = hasPermission(user.role, "entries:manage:any");
    const authorFilter = isAny ? sql`` : sql` AND e.author_id = ${user.id}`;
    const cols = summaryOnly
      ? sql`e.id AS entry_id, e.slug, t.locale, t.title, t.render_version, t.render_mode`
      : sql`e.id AS entry_id, e.slug, t.locale, t.title, t.content_md, t.render_version, t.render_mode`;
    const fromJoin = sql`FROM entry_translations t INNER JOIN entries e ON t.entry_id = e.id`;
    const rows = await queryAll<{
      entry_id: number;
      slug: string;
      locale: string;
      title: string;
      content_md?: string;
      render_version: number;
      render_mode: string;
    }>(
      db,
      sql`SELECT ${cols} ${fromJoin} WHERE t.render_version < ${targetVersion}${authorFilter} ORDER BY e.id ASC, t.locale ASC${limitClause}`,
    );

    const items: StaleRenderItemDTO[] = rows.map((r) => ({
      entryId: r.entry_id,
      slug: r.slug,
      locale: r.locale as SupportedLocale,
      title: r.title,
      contentMd: summaryOnly ? "" : (r.content_md ?? ""),
      renderVersion: r.render_version,
      renderMode: r.render_mode as StaleRenderItemDTO["renderMode"],
    }));

    const payload: StaleRendersResponse = {
      items,
      currentRenderVersion: targetVersion,
      outdatedCount: items.length,
      minCachedVersion: items.length > 0 ? Math.min(...items.map((i) => i.renderVersion)) : null,
    };

    return c.json(payload);
  });

  app.post("/rerender", async (c) => {
    const user = c.get("user")!;
    assertCanManageEntries(user.role);

    let rawBody: unknown = {};
    try {
      const text = await c.req.text();
      if (text.trim().length > 0) {
        rawBody = JSON.parse(text);
      }
    } catch {
      return validationErrorResponse(c, "entries.invalidRenderPayload", [
        { message: "Invalid JSON body" },
      ]);
    }
    const parsed = v.safeParse(RerenderStaleEntriesSchema, rawBody);
    if (!parsed.success) {
      return validationErrorResponse(c, "entries.invalidRenderPayload", parsed.issues);
    }
    const input: RerenderStaleEntriesInput = parsed.output;
    const batchSize =
      input.batchSize !== undefined && Number.isFinite(input.batchSize)
        ? Math.min(
            MAX_RERENDER_BATCH_SIZE,
            Math.max(MIN_RERENDER_BATCH_SIZE, Math.trunc(input.batchSize)),
          )
        : DEFAULT_RERENDER_BATCH_SIZE;
    const targetVersion =
      input.targetVersion !== undefined &&
      Number.isFinite(input.targetVersion) &&
      input.targetVersion >= 1
        ? Math.min(Math.trunc(input.targetVersion), 10000)
        : RENDER_VERSION;

    const db = c.get("db");
    const isAny = hasPermission(user.role, "entries:manage:any");
    const authorFilter = isAny ? sql`` : sql` AND e.author_id = ${user.id}`;
    const rows = await queryAll<{
      entry_id: number;
      locale: string;
      content_md: string;
    }>(
      db,
      sql`SELECT e.id AS entry_id, t.locale, t.content_md FROM entry_translations t INNER JOIN entries e ON t.entry_id = e.id WHERE t.render_version < ${targetVersion}${authorFilter} ORDER BY e.id ASC, t.locale ASC LIMIT ${batchSize}`,
    );

    const nowIso = new Date().toISOString();
    const markdownHooks = getMarkdownHooks?.();
    const updateStmts: D1PreparedStatement[] = [];
    const ftsStmts: D1PreparedStatement[] = [];
    let processed = 0;
    let failed = 0;

    for (const row of rows) {
      try {
        const compiled = await renderMarkdownEdgeFallback(row.content_md, {
          ...markdownHooks,
          allowStyleBlocks: true,
        });
        updateStmts.push(
          prepUpdate(
            db,
            "entry_translations",
            {
              rendered_html: compiled.renderedHtml,
              toc_json: JSON.stringify(compiled.toc),
              features_json: JSON.stringify(compiled.features),
              render_version: compiled.renderVersion,
              render_mode: compiled.renderMode,
              plain_text: compiled.plainText,
              updated_at: nowIso,
            },
            { entry_id: row.entry_id, locale: row.locale },
          ),
        );
        if (compiled.plainText) {
          ftsStmts.push(
            db
              .prepare("UPDATE entries_fts SET plain_text = ? WHERE entry_id = ? AND locale = ?")
              .bind(compiled.plainText, row.entry_id, row.locale),
          );
        }
        processed += 1;
      } catch {
        failed += 1;
      }
    }

    let cacheEpoch: number | undefined;
    if (processed > 0) {
      updateStmts.push(prepareCacheEpochBumpStatement(db, nowIso));
      const results = await db.batch(updateStmts);
      cacheEpoch = parseCacheEpochFromBatchResult(
        results[results.length - 1] as D1Result<{ value_json?: string }>,
      );
      if (ftsStmts.length > 0) {
        await db.batch(ftsStmts).catch(() => {
          // Best-effort FTS sync; ignore missing FTS table in minimal schemas.
        });
      }
    }

    const remainingRows = await queryAll<{ count: number }>(
      db,
      sql`SELECT COUNT(*) AS count FROM entry_translations t INNER JOIN entries e ON t.entry_id = e.id WHERE t.render_version < ${targetVersion}${authorFilter}`,
    );
    const remaining = Number(remainingRows[0]?.count ?? 0);

    setCacheScope(c, processed > 0 ? "all" : "none");
    const payload: RerenderStaleEntriesResponse = {
      processed,
      failed,
      remaining,
      currentRenderVersion: targetVersion,
      ...(cacheEpoch !== undefined ? { cacheEpoch } : {}),
    };
    return c.json(payload);
  });

  return app;
}
