import {
  BatchTranslateEntriesSchema,
  BatchTranslateStepSchema,
  type I18nSettings,
  type InferOutput,
  PatchTranslationRenderSchema,
  type StaleRenderItemDTO,
  type StaleRendersResponse,
  type SupportedLocale,
  v,
} from "@openrin/contracts";
import { Router, type RouterContext } from "@openrin/contracts/router";
import {
  canManageEntry,
  DEFAULT_I18N_SETTINGS,
  hasPermission,
  parseCacheEpochFromBatchResult,
  prepareCacheEpochBumpStatement,
  SETTING_KEYS,
} from "@openrin/core";
import { findOne, prepUpdate, queryAll, sql, type TableRow } from "@openrin/db";
import {
  detectFeatures,
  extractPlainText,
  injectHeadingIdsAndExtractToc,
  RENDER_VERSION,
  sanitizeRenderedHtml,
} from "@openrin/markdown/edge";
import type { ServerEnv } from "@openrin/server";
import {
  cancelBatchTranslateJob,
  readBatchTranslateJob,
  startBatchTranslateJob,
  translateEntryToLocale,
} from "@openrin/server/ai-translate";
import { resolveTaskQueue, resolveWorkersAi } from "@openrin/server/bindings";
import {
  AppError,
  resolveRequestLocaleFromContext,
  validateJson,
  validationErrorResponse,
} from "@openrin/server/errors";
import type { StoredAiConfig } from "@openrin/server/settings-store";
import { type BackgroundTaskPayload, enqueueOrRunTaskBatch } from "@openrin/server/task-queue";
import { parseIdParam, safeJsonParse } from "@openrin/server/utils";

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
        ? sql`SELECT e.id AS entry_id, e.slug, t.locale, t.title, t.render_version, t.render_mode FROM entry_translations t INNER JOIN entries e ON t.entry_id = e.id WHERE t.render_mode = 'edge-fallback'${authorFilter} UNION SELECT e.id AS entry_id, e.slug, t.locale, t.title, t.render_version, t.render_mode FROM entry_translations t INNER JOIN entries e ON t.entry_id = e.id WHERE t.render_version < ${targetVersion}${authorFilter}`
        : sql`SELECT e.id AS entry_id, e.slug, t.locale, t.title, t.content_md, t.render_version, t.render_mode FROM entry_translations t INNER JOIN entries e ON t.entry_id = e.id WHERE t.render_mode = 'edge-fallback'${authorFilter} UNION SELECT e.id AS entry_id, e.slug, t.locale, t.title, t.content_md, t.render_version, t.render_mode FROM entry_translations t INNER JOIN entries e ON t.entry_id = e.id WHERE t.render_version < ${targetVersion}${authorFilter}`,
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

export function createTranslateBatchRouter(): Router<ServerEnv> {
  const app = new Router<ServerEnv>();
  app.get("/status", async (c) => {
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
    "/",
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
      const input = c.req.valid<InferOutput<typeof BatchTranslateEntriesSchema>>("json");
      const isAny = hasPermission(user.role, "entries:manage:any");

      const entryConds: string[] = [];
      const entryArgs: unknown[] = [];
      if (input.type === "post" || input.type === "page") {
        entryConds.push("type = ?");
        entryArgs.push(input.type);
      }
      if (!isAny) {
        entryConds.push("author_id = ?");
        entryArgs.push(user.id);
      }
      if (input.entryIds?.length) {
        entryConds.push(`id IN (${input.entryIds.map(() => "?").join(", ")})`);
        entryArgs.push(...input.entryIds);
      }
      const entryWhereSql = entryConds.length > 0 ? `WHERE ${entryConds.join(" AND ")} ` : "";
      const trWhereSql =
        entryConds.length > 0
          ? `WHERE ${entryConds
              .join(" AND ")
              .replace(/\btype\b/g, "e.type")
              .replace(/\bauthor_id\b/g, "e.author_id")
              .replace(/\bid IN\b/g, "e.id IN")} `
          : "";

      const [settingsRes, entriesRes, trRes] = await db.batch([
        db
          .prepare("SELECT key, value_json FROM site_settings WHERE key IN (?, ?)")
          .bind(SETTING_KEYS.AI_CONFIG, SETTING_KEYS.I18N_CONFIG),
        db.prepare(`SELECT * FROM entries ${entryWhereSql}ORDER BY id ASC`).bind(...entryArgs),
        db
          .prepare(
            `SELECT t.entry_id, t.locale, t.sort_order FROM entry_translations t INNER JOIN entries e ON t.entry_id = e.id ${trWhereSql}ORDER BY t.sort_order ASC, t.id ASC`,
          )
          .bind(...entryArgs),
      ]);

      const settingsRows = (settingsRes?.results ?? []) as Array<{
        key: string;
        value_json: string;
      }>;
      const settingsMap = new Map(settingsRows.map((r) => [r.key, r.value_json]));
      const aiConfig = safeJsonParse<StoredAiConfig>(settingsMap.get(SETTING_KEYS.AI_CONFIG), {
        apiUrl: "",
        model: "",
        prompt: "",
        apiKey: "",
      });
      const hasAi =
        Boolean(resolveWorkersAi(c.env)) ||
        Boolean(aiConfig.apiKey?.trim() && aiConfig.apiUrl?.trim());
      if (!hasAi) {
        throw new AppError("BAD_REQUEST", 400, "ai.notConfigured");
      }

      const i18n = safeJsonParse<I18nSettings>(
        settingsMap.get(SETTING_KEYS.I18N_CONFIG),
        DEFAULT_I18N_SETTINGS,
      );
      const targetLocales = [...new Set(input.targetLocales ?? i18n.enabledLocales)];
      const candidateEntries = (entriesRes?.results ?? []) as TableRow<"entries">[];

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

      const trRows = (trRes?.results ?? []) as Array<{
        entry_id: number;
        locale: string;
        sort_order: number;
      }>;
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

      const queueBound = Boolean(resolveTaskQueue(c.env));
      const expectedMode = queueBound ? "queue" : input.clientDriven ? "browser" : "async";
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

      if (expectedMode === "browser") {
        return c.json(
          {
            ok: true,
            mode: "browser",
            jobId,
            queuedTasks: tasks.length,
            entryCount: distinctEntryIds.size,
            targetLocales,
            pendingTasks: tasks,
          },
          200,
        );
      }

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

  app.post(
    "/step",
    validateJson(BatchTranslateStepSchema, "ai.invalidTranslatePayload"),
    async (c) => {
      const user = c.get("user")!;
      const isAny = hasPermission(user.role, "entries:manage:any");
      const isOwn = hasPermission(user.role, "entries:manage:own");
      if (!isAny && !isOwn) {
        throw new AppError("FORBIDDEN", 403, "entries.insufficientPermission");
      }

      const input = c.req.valid<InferOutput<typeof BatchTranslateStepSchema>>("json");
      const rawDb = c.get("rawDb");
      if (!isAny) {
        const entryRow = await findOne(c.get("db"), "entries", { id: input.entryId });
        if (!entryRow) {
          throw new AppError("NOT_FOUND", 404, "entries.notFound");
        }
        if (!canManageEntry(user, entryRow.author_id)) {
          throw new AppError("FORBIDDEN", 403, "entries.notOwner");
        }
      }

      const uiLocale = resolveRequestLocaleFromContext(c);
      const res = await translateEntryToLocale(rawDb, input.entryId, input.targetLocale, {
        sourceLocale: input.sourceLocale,
        overwrite: Boolean(input.overwrite),
        uiLocale,
        env: c.env,
        jobId: input.jobId,
      });
      const job = await readBatchTranslateJob(rawDb);
      return c.json({ ok: res.ok, skipped: res.skipped, reason: res.reason, job });
    },
  );

  app.post("/cancel", async (c) => {
    const user = c.get("user")!;
    if (
      !hasPermission(user.role, "entries:manage:any") &&
      !hasPermission(user.role, "entries:manage:own")
    ) {
      throw new AppError("FORBIDDEN", 403, "entries.insufficientPermission");
    }
    let jobId: string | undefined;
    try {
      const body = (await c.req.json()) as { jobId?: unknown };
      if (typeof body?.jobId === "string" && body.jobId.trim()) {
        jobId = body.jobId.trim();
      }
    } catch {
      // Optional JSON body
    }
    const job = await cancelBatchTranslateJob(c.get("rawDb"), jobId);
    return c.json({ ok: true, job });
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
  const input = parsed.output;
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

  const clean = sanitizeRenderedHtml(input.renderedHtml);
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
  return c.json({ ok: true, cacheEpoch });
}
