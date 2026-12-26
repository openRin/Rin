import { canManageEntry, isMissingAllowRawHtmlColumnError } from "@openrin/blog-core";
import {
  BatchTranslateEntriesSchema,
  BatchTranslateStepSchema,
} from "@openrin/blog-core/contracts";
import type { I18nSettings, InferOutput, SupportedLocale } from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import { DEFAULT_I18N_SETTINGS, hasPermission, isAdmin, SETTING_KEYS } from "@openrin/core";
import { batchStatements, chunkArray, findOne } from "@openrin/db";
import type { MarkdownPluginHooks } from "@openrin/markdown/edge";
import type { ServerEnv } from "@openrin/server";
import { resolveTaskQueue, resolveWorkersAi } from "@openrin/server/bindings";
import { AppError, resolveRequestLocaleFromContext, validateJson } from "@openrin/server/errors";
import type { StoredAiConfig } from "@openrin/server/settings-store";
import { finishJob } from "@openrin/server/task-manager";
import {
  type BackgroundTaskPayload,
  enqueueTaskBatch,
  requireTaskQueue,
} from "@openrin/server/task-queue";
import { safeJsonParse } from "@openrin/server/utils";
import {
  cancelBatchTranslateJob,
  readBatchTranslateJob,
  startBatchTranslateJob,
  translateEntryToLocale,
} from "../ai/translate-entry.ts";
import {
  cancelAuthorizedTranslateBackgroundJob,
  createBatchTranslateBackgroundJob,
} from "../ai/translate-job.ts";

import { captureEntryWrites } from "../provenance.ts";
import { assertCanManageEntries, createStaleRendersRouter } from "./entries-stale-renders.ts";

export { createStaleRendersRouter };

function emptyTranslatePayload(mode: "queue" | "browser" | "async", targetLocales: string[]) {
  return { ok: true, mode, jobId: "", queuedTasks: 0, entryCount: 0, targetLocales };
}

export function createTranslateBatchRouter(
  getMarkdownHooks?: () => MarkdownPluginHooks | undefined,
): Router<ServerEnv> {
  const app = new Router<ServerEnv>();
  app.get("/status", async (c) => {
    assertCanManageEntries(c.get("user")!.role);
    const job = await readBatchTranslateJob(c.get("rawDb"));
    return c.json({ job, queueBound: Boolean(resolveTaskQueue(c.env)) });
  });

  app.post(
    "/",
    validateJson(BatchTranslateEntriesSchema, "ai.invalidTranslatePayload"),
    async (c) => {
      const user = c.get("user")!;
      assertCanManageEntries(user.role);

      const db = c.get("db");
      const rawDb = c.get("rawDb");
      const input = c.req.valid<InferOutput<typeof BatchTranslateEntriesSchema>>("json");
      const isAny = hasPermission(user.role, "entries:manage:any");

      const baseConds: string[] = [];
      const baseArgs: unknown[] = [];
      if (input.type === "post" || input.type === "page") {
        baseConds.push("type = ?");
        baseArgs.push(input.type);
      }
      if (!isAny) {
        baseConds.push("author_id = ?");
        baseArgs.push(user.id);
      }
      const uniqueEntryIds = input.entryIds?.length ? [...new Set(input.entryIds)] : null;
      const idChunks = uniqueEntryIds ? chunkArray(uniqueEntryIds, 75) : [null];
      const stmts: D1PreparedStatement[] = [
        db
          .prepare("SELECT key, value_json FROM site_settings WHERE key IN (?, ?)")
          .bind(SETTING_KEYS.AI_CONFIG, SETTING_KEYS.I18N_CONFIG),
      ];
      const canEditRawHtml = isAdmin(user.role);
      const runBatchQuery = (excludeRawHtml: boolean) => {
        const trStmts: D1PreparedStatement[] = [];
        for (const chunk of idChunks) {
          const conds = chunk
            ? [...baseConds, `id IN (${chunk.map(() => "?").join(", ")})`]
            : baseConds;
          if (excludeRawHtml) {
            conds.push("COALESCE(e.allow_raw_html, 0) = 0");
          }
          const args = chunk ? [...baseArgs, ...chunk] : baseArgs;
          const trWhereSql =
            conds.length > 0
              ? `WHERE ${conds
                  .join(" AND ")
                  .replace(/\btype\b/g, "e.type")
                  .replace(/\bauthor_id\b/g, "e.author_id")
                  .replace(/\bid IN\b/g, "e.id IN")} `
              : "";
          trStmts.push(
            db
              .prepare(
                `SELECT t.entry_id, t.locale, t.sort_order FROM entry_translations t INNER JOIN entries e ON t.entry_id = e.id ${trWhereSql}ORDER BY t.entry_id ASC, t.sort_order ASC, t.id ASC`,
              )
              .bind(...args),
          );
        }
        return batchStatements(db, [...stmts, ...trStmts], 50);
      };
      let batchRes: Awaited<ReturnType<typeof runBatchQuery>>;
      try {
        batchRes = await runBatchQuery(!canEditRawHtml);
      } catch (err) {
        if (canEditRawHtml || !isMissingAllowRawHtmlColumnError(err)) throw err;
        batchRes = await runBatchQuery(false);
      }
      const settingsRes = batchRes[0];
      const chunkCount = idChunks.length;
      const trRows = batchRes
        .slice(1, 1 + chunkCount)
        .flatMap(
          (res) =>
            (res?.results ?? []) as Array<{ entry_id: number; locale: string; sort_order: number }>,
        );
      const candidateEntryIds = [...new Set(trRows.map((tr) => tr.entry_id))].sort((a, b) => a - b);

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

      if (candidateEntryIds.length === 0 || targetLocales.length === 0) {
        return c.json(
          emptyTranslatePayload(resolveTaskQueue(c.env) ? "queue" : "async", targetLocales),
        );
      }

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

      for (const entryId of candidateEntryIds) {
        const existingLocales = localesByEntry.get(entryId) ?? [];
        if (existingLocales.length === 0) continue;
        const sourceLocale = existingLocales.includes(i18n.defaultLocale)
          ? i18n.defaultLocale
          : existingLocales[0]!;

        for (const targetLocale of targetLocales) {
          if (targetLocale === sourceLocale) continue;
          if (!input.overwrite && existingLocales.includes(targetLocale)) continue;
          tasks.push({
            entryId,
            sourceLocale,
            targetLocale,
            overwrite: Boolean(input.overwrite),
          });
          distinctEntryIds.add(entryId);
        }
      }

      const queueBound = Boolean(resolveTaskQueue(c.env));
      const expectedMode = queueBound ? "queue" : input.clientDriven ? "browser" : "async";
      if (tasks.length === 0) {
        return c.json(emptyTranslatePayload(expectedMode, targetLocales));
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

      requireTaskQueue(c.env);
      const bgJob = await createBatchTranslateBackgroundJob(rawDb, {
        jobId,
        userId: user.id,
        isAny,
        total: tasks.length,
        entryCount: distinctEntryIds.size,
        targetLocales,
      });

      const payloadTasks: BackgroundTaskPayload[] = tasks.map((t) => ({
        type: "ai-translate-entry",
        data: { ...t, jobId },
        ...(bgJob ? { _job: { id: bgJob.id, generation: bgJob.generation, managed: true } } : {}),
      }));

      try {
        await enqueueTaskBatch(c.env, payloadTasks);
      } catch (err) {
        if (bgJob) {
          await finishJob(rawDb, bgJob.id, "failed", {
            error: err instanceof Error ? err.message : String(err),
          });
        }
        throw err;
      }
      const mode = "queue" as const;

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
      assertCanManageEntries(user.role);
      const isAny = hasPermission(user.role, "entries:manage:any");

      const input = c.req.valid<InferOutput<typeof BatchTranslateStepSchema>>("json");
      const rawDb = c.get("rawDb");
      const entryRow = await findOne(c.get("db"), "entries", { id: input.entryId });
      if (!entryRow) {
        throw new AppError("NOT_FOUND", 404, "entries.notFound");
      }
      if (!isAny && !canManageEntry(user, entryRow.author_id)) {
        throw new AppError("FORBIDDEN", 403, "entries.notOwner");
      }
      if (entryRow.allow_raw_html && !isAdmin(user.role)) {
        throw new AppError("FORBIDDEN", 403, "entries.rawHtmlAdminOnly");
      }

      const uiLocale = resolveRequestLocaleFromContext(c);
      const finishWrites = captureEntryWrites(c.get("writeProvenance"));
      const res = await translateEntryToLocale(rawDb, input.entryId, input.targetLocale, {
        sourceLocale: input.sourceLocale,
        overwrite: Boolean(input.overwrite),
        uiLocale,
        env: c.env,
        jobId: input.jobId,
        actorRole: user.role,
        markdownHooks: getMarkdownHooks?.(),
      });
      const isPublished = entryRow.status === "published";
      const isListed = isPublished && Boolean(entryRow.listed);
      const updated = res.ok && !res.skipped;
      finishWrites(
        [input.entryId],
        updated && isPublished ? [input.entryId] : [],
        updated && isListed ? [input.entryId] : [],
      );
      const job = await readBatchTranslateJob(rawDb);
      return c.json({ ok: res.ok, skipped: res.skipped, reason: res.reason, job });
    },
  );

  app.post("/cancel", async (c) => {
    const user = c.get("user")!;
    assertCanManageEntries(user.role);
    const isAny = hasPermission(user.role, "entries:manage:any");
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
    const targetId = jobId || job?.id;
    if (targetId) {
      await cancelAuthorizedTranslateBackgroundJob(c.get("rawDb"), targetId, {
        id: user.id,
        isAny,
      });
    }
    return c.json({ ok: true, job });
  });
  return app;
}
