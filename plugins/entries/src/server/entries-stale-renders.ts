import { canManageEntry } from "@openrin/blog-core";
import {
  PatchTranslationRenderSchema,
  type StaleRenderItemDTO,
  type StaleRendersResponse,
} from "@openrin/blog-core/contracts";
import { type InferOutput, type SupportedLocale, v } from "@openrin/contracts";
import { Router, type RouterContext } from "@openrin/contracts/router";
import {
  hasPermission,
  parseCacheEpochFromBatchResult,
  prepareCacheEpochBumpStatement,
} from "@openrin/core";
import { findOne, prepUpdate, queryAll, sql } from "@openrin/db";
import {
  detectFeatures,
  extractPlainText,
  injectHeadingIdsAndExtractToc,
  RENDER_VERSION,
  sanitizeRenderedHtml,
} from "@openrin/markdown/edge";
import type { ServerEnv } from "@openrin/server";
import { resourceCacheScope, setCacheScope } from "@openrin/server/cache-scope";
import { AppError, validationErrorResponse } from "@openrin/server/errors";
import { parseIdParam } from "@openrin/server/utils";

export function createStaleRendersRouter(): Router<ServerEnv> {
  const app = new Router<ServerEnv>();
  app.get("/", async (c) => {
    const user = c.get("user")!;
    if (
      !hasPermission(user.role, "entries:manage:any") &&
      !hasPermission(user.role, "entries:manage:own")
    ) {
      throw new AppError("FORBIDDEN", 403, "entries.insufficientPermission");
    }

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
      summaryOnly
        ? sql`SELECT e.id AS entry_id, e.slug, t.locale, t.title, t.render_version, t.render_mode FROM entry_translations t INNER JOIN entries e ON t.entry_id = e.id WHERE t.render_mode = 'edge-fallback'${authorFilter} UNION SELECT e.id AS entry_id, e.slug, t.locale, t.title, t.render_version, t.render_mode FROM entry_translations t INNER JOIN entries e ON t.entry_id = e.id WHERE t.render_version < ${targetVersion}${authorFilter}${limitClause}`
        : sql`SELECT e.id AS entry_id, e.slug, t.locale, t.title, t.content_md, t.render_version, t.render_mode FROM entry_translations t INNER JOIN entries e ON t.entry_id = e.id WHERE t.render_mode = 'edge-fallback'${authorFilter} UNION SELECT e.id AS entry_id, e.slug, t.locale, t.title, t.content_md, t.render_version, t.render_mode FROM entry_translations t INNER JOIN entries e ON t.entry_id = e.id WHERE t.render_version < ${targetVersion}${authorFilter}${limitClause}`,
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

    const outdatedItems = items.filter((item) => item.renderVersion < targetVersion);
    const payload: StaleRendersResponse = {
      items,
      currentRenderVersion: targetVersion,
      outdatedCount: outdatedItems.length,
      fallbackCount: items.filter((item) => item.renderMode === "edge-fallback").length,
      minCachedVersion:
        outdatedItems.length > 0 ? Math.min(...outdatedItems.map((i) => i.renderVersion)) : null,
    };

    return c.json(payload);
  });
  return app;
}

export async function handlePatchTranslationRender(c: RouterContext<ServerEnv>): Promise<Response> {
  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return validationErrorResponse(c, "entries.invalidRenderPayload", [
      { message: "Invalid JSON body" },
    ]);
  }
  const parsed = v.safeParse(PatchTranslationRenderSchema, rawBody);
  if (!parsed.success) {
    return validationErrorResponse(c, "entries.invalidRenderPayload", parsed.issues);
  }
  const input: InferOutput<typeof PatchTranslationRenderSchema> = parsed.output;
  const user = c.get("user")!;
  const id = parseIdParam(c, "id", "entries.invalidId");
  const locale = c.req.param("locale");

  const db = c.get("db");
  const entryRow = await findOne(db, "entries", { id });
  if (!entryRow) {
    throw new AppError("NOT_FOUND", 404, "entries.notFound");
  }
  if (!canManageEntry(user, entryRow.author_id)) {
    throw new AppError("FORBIDDEN", 403, "entries.notOwner");
  }

  const clean = await sanitizeRenderedHtml(input.renderedHtml, { allowStyleBlocks: true });
  const { html, toc: extractedToc } = injectHeadingIdsAndExtractToc(clean);
  const plainText = extractPlainText(html);
  const toc = input.toc && input.toc.length > 0 ? input.toc : extractedToc;
  const features = input.features ?? detectFeatures("", html);

  const nowIso = new Date().toISOString();
  const results = await db.batch([
    prepUpdate(
      db,
      "entry_translations",
      {
        rendered_html: html,
        toc_json: JSON.stringify(toc),
        features_json: JSON.stringify(features),
        render_version: input.renderVersion,
        render_mode: input.renderMode,
        plain_text: plainText,
        updated_at: nowIso,
      },
      { entry_id: id, locale },
    ),
    prepareCacheEpochBumpStatement(db, nowIso),
  ]);

  const cacheEpoch = parseCacheEpochFromBatchResult(
    results[1] as D1Result<{ value_json?: string }>,
  );
  setCacheScope(c, entryRow.status === "published" ? resourceCacheScope("entry", id) : "none");
  return c.json({ ok: true, cacheEpoch });
}
