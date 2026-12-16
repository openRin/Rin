import {
  BatchTranslateEntriesSchema,
  type I18nSettings,
  type InferOutput,
  PatchTranslationRenderSchema,
  type StaleRenderItemDTO,
  type SupportedLocale,
} from "@openrin/contracts";
import {
  bumpCacheEpoch,
  canManageEntry,
  DEFAULT_I18N_SETTINGS,
  hasPermission,
  readSetting,
  SETTING_KEYS,
} from "@openrin/core";
import { findMany, findOne, queryAll, sql, updateRow } from "@openrin/db";
import {
  detectFeatures,
  extractPlainText,
  injectHeadingIdsAndExtractToc,
  RENDER_VERSION,
  sanitizeRenderedHtml,
} from "@openrin/markdown/edge";
import {
  isAiConfigured,
  readBatchTranslateJob,
  startBatchTranslateJob,
  translateEntryToLocale,
} from "../ai-translate-entry.ts";
import { resolveTaskQueue } from "../cf-bindings.ts";
import type { ServerEnv } from "../env.ts";
import { AppError, resolveRequestLocaleFromContext, validateJson } from "../errors.ts";
import type { Router } from "../router.ts";
import { type BackgroundTaskPayload, enqueueOrRunTaskBatch } from "../runtime.ts";
import { parseIdParam } from "../utils.ts";

export function registerEntryBatchRoutes(app: Router<ServerEnv>): void {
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

  app.get("/translate-batch/status", async (c) => {
    const user = c.get("user")!;
    if (
      !hasPermission(user.role, "entries:manage:any") &&
      !hasPermission(user.role, "entries:manage:own")
    ) {
      throw new AppError("FORBIDDEN", 403, "entries.insufficientPermission");
    }

    const job = await readBatchTranslateJob(c.get("rawDb"));
    return c.json({ job, queueBound: Boolean(resolveTaskQueue(c.env)) });
  });

  app.post(
    "/translate-batch",
    validateJson(BatchTranslateEntriesSchema, "ai.invalidTranslatePayload"),
    async (c) => {
      const user = c.get("user")!;
      if (
        !hasPermission(user.role, "entries:manage:any") &&
        !hasPermission(user.role, "entries:manage:own")
      ) {
        throw new AppError("FORBIDDEN", 403, "entries.insufficientPermission");
      }

      const db = c.get("db");
      const rawDb = c.get("rawDb");
      if (!(await isAiConfigured(db, c.env))) {
        throw new AppError("BAD_REQUEST", 400, "ai.notConfigured");
      }

      const input = c.req.valid<InferOutput<typeof BatchTranslateEntriesSchema>>("json");
      const i18n = await readSetting<I18nSettings>(
        db,
        SETTING_KEYS.I18N_CONFIG,
        DEFAULT_I18N_SETTINGS,
      );
      const targetLocales = [...new Set(input.targetLocales ?? i18n.enabledLocales)];

      const isAny = hasPermission(user.role, "entries:manage:any");
      const entryRows = await findMany(db, "entries", {
        where: {
          type: input.type,
          author_id: isAny ? undefined : user.id,
        },
        orderBy: "id ASC",
      });

      const entryIdFilter = input.entryIds?.length ? new Set(input.entryIds) : null;
      const candidateEntries = entryIdFilter
        ? entryRows.filter((row) => entryIdFilter.has(row.id))
        : entryRows;

      if (candidateEntries.length === 0 || targetLocales.length === 0) {
        return c.json({
          ok: true,
          mode: resolveTaskQueue(c.env) ? "queue" : "async",
          jobId: "",
          queuedTasks: 0,
          entryCount: 0,
          targetLocales,
        });
      }

      const candidateIds = candidateEntries.map((row) => row.id);
      const trRows = await queryAll<{ entry_id: number; locale: string; sort_order: number }>(
        db,
        sql`SELECT entry_id, locale, sort_order FROM entry_translations WHERE entry_id IN ${sql.in(candidateIds)} ORDER BY sort_order ASC, id ASC`,
      );
      const localesByEntry = new Map<number, SupportedLocale[]>();
      for (const tr of trRows) {
        const list = localesByEntry.get(tr.entry_id) ?? [];
        list.push(tr.locale as SupportedLocale);
        localesByEntry.set(tr.entry_id, list);
      }

      const tasks: Array<{
        entryId: number;
        sourceLocale: SupportedLocale;
        targetLocale: SupportedLocale;
        overwrite: boolean;
      }> = [];
      const distinctEntryIds = new Set<number>();

      for (const entry of candidateEntries) {
        const existingLocales = localesByEntry.get(entry.id) ?? [];
        if (existingLocales.length === 0) continue;
        const sourceLocale = existingLocales.includes(i18n.defaultLocale)
          ? i18n.defaultLocale
          : existingLocales[0]!;

        for (const targetLocale of targetLocales) {
          if (targetLocale === sourceLocale) continue;
          if (!input.overwrite && existingLocales.includes(targetLocale)) continue;
          tasks.push({
            entryId: entry.id,
            sourceLocale,
            targetLocale,
            overwrite: Boolean(input.overwrite),
          });
          distinctEntryIds.add(entry.id);
        }
      }

      const expectedMode = resolveTaskQueue(c.env) ? "queue" : "async";
      if (tasks.length === 0) {
        return c.json({
          ok: true,
          mode: expectedMode,
          jobId: "",
          queuedTasks: 0,
          entryCount: 0,
          targetLocales,
        });
      }

      const jobId = crypto.randomUUID();
      await startBatchTranslateJob(rawDb, jobId, expectedMode, tasks.length);

      const payloadTasks: BackgroundTaskPayload[] = tasks.map((t) => ({
        type: "ai-translate-entry",
        data: { ...t, jobId },
      }));
      const uiLocale = resolveRequestLocaleFromContext(c);

      const mode = await enqueueOrRunTaskBatch(
        c.env,
        c.executionCtx,
        payloadTasks,
        async (batchTasks) => {
          for (const task of batchTasks) {
            const entryId = Number(task.data.entryId);
            const targetLocale = task.data.targetLocale as SupportedLocale;
            const sourceLocale = task.data.sourceLocale as SupportedLocale;
            const overwrite = task.data.overwrite === true;
            await translateEntryToLocale(rawDb, entryId, targetLocale, {
              sourceLocale,
              overwrite,
              uiLocale,
              env: c.env,
              jobId,
            });
          }
        },
      );

      return c.json(
        {
          ok: true,
          mode,
          jobId,
          queuedTasks: tasks.length,
          entryCount: distinctEntryIds.size,
          targetLocales,
        },
        202,
      );
    },
  );

  app.patch(
    "/:id/translations/:locale/render",
    validateJson(PatchTranslationRenderSchema, "entries.invalidRenderPayload"),
    async (c) => {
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
}
