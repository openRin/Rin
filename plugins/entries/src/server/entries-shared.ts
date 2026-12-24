import {
  canManageEntry,
  isMissingCategoriesTableFkError,
  repairDanglingCategoryForeignKey,
} from "@openrin/blog-core";
import { isMissingPinnedAtColumnError } from "@openrin/blog-core/fast-reader";
import type { RinD1Database } from "@openrin/contracts";
import { isMissingTableError } from "@openrin/core";
import { findOne, type TableRow } from "@openrin/db";
import type { ServerEnv } from "@openrin/server";
import { AppError } from "@openrin/server/errors";
import { createBackgroundJob, finishJob } from "@openrin/server/task-manager";
import { type BackgroundTaskPayload, enqueueTaskBatch } from "@openrin/server/task-queue";
import { COMPILE_TRANSLATION_TASK } from "./translation-compile-constants.ts";

export const DEFAULT_FEATURES_JSON =
  '{"hasCode":false,"hasMath":false,"hasMermaid":false,"hasImages":false}';

export const ENTRY_TRANSLATION_SUMMARY_COLS =
  "t.entry_id, t.locale, t.title, t.render_version, t.render_mode";

export type HydrateApplier = (
  results: ReadonlyArray<{ results?: unknown[] }>,
  offset: number,
  entries: Array<Record<string, unknown>>,
) => number;

export function isUniqueSlugError(err: unknown): boolean {
  return err instanceof Error && /UNIQUE constraint failed/i.test(err.message);
}

export async function runEntryWriteWithSchemaFallback<T>(
  rawDb: D1Database | undefined,
  exec: (includePinnedAt: boolean) => Promise<T>,
  onError?: (err: unknown) => never,
): Promise<T> {
  let includePinnedAt = true;
  let repairedCategoryFk = false;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await exec(includePinnedAt);
    } catch (err) {
      if (!repairedCategoryFk && rawDb && isMissingCategoriesTableFkError(err)) {
        repairedCategoryFk = true;
        if (await repairDanglingCategoryForeignKey(rawDb)) {
          continue;
        }
      }
      if (includePinnedAt && isMissingPinnedAtColumnError(err)) {
        includePinnedAt = false;
        continue;
      }
      if (onError) onError(err);
      throw err;
    }
  }
  throw new Error("Exhausted entry write schema fallback retries");
}

export async function runWithPinnedAtFallback<T>(
  exec: (includePinnedAt: boolean) => Promise<T>,
  onError?: (err: unknown) => never,
  rawDb?: D1Database,
): Promise<T> {
  return runEntryWriteWithSchemaFallback(rawDb, exec, onError);
}

export function applyHydrateAppliers(
  results: ReadonlyArray<{ results?: unknown[] }>,
  startOffset: number,
  target: Array<Record<string, unknown>>,
  appliers: readonly HydrateApplier[],
): void {
  let offset = startOffset;
  for (const fn of appliers) {
    offset += fn(results, offset, target);
  }
}

export function computeNextPinnedAt(
  nextPinned: boolean,
  existingPinned: unknown,
  existingPinnedAt: string | null | undefined,
  nowIso: string,
): string | null {
  if (!nextPinned) return null;
  return existingPinned ? (existingPinnedAt ?? nowIso) : nowIso;
}

export function resolveEntryRefLabel(
  translations: ReadonlyArray<{ title: string }>,
  fallbackSlug: string,
): string {
  return translations.find((t) => t.title.trim())?.title.trim() || fallbackSlug;
}

export function mapEntryBaseFields(row: TableRow<"entries">) {
  return {
    id: row.id,
    slug: row.slug,
    type: row.type as "post" | "page",
    status: row.status as "draft" | "published" | "archived",
    pinned: Boolean(row.pinned),
    listed: Boolean(row.listed),
    allowRawHtml: Boolean(row.allow_raw_html),
    hasPassword: Boolean(row.password_hash),
    passwordHint: row.password_hint ?? null,
    coverImage: row.cover_image,
    publishedAt: row.published_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    authorId: row.author_id,
    tagSlugs: [] as string[],
  };
}

export async function loadOwnedEntry(
  db: Parameters<typeof findOne>[0],
  user: Parameters<typeof canManageEntry>[0],
  id: number,
): Promise<TableRow<"entries">> {
  const existing = await findOne(db, "entries", { id });
  if (!existing) {
    throw new AppError("NOT_FOUND", 404, "entries.notFound");
  }
  if (!canManageEntry(user, existing.author_id)) {
    throw new AppError("FORBIDDEN", 403, "entries.notOwner");
  }
  return existing;
}

export async function emitAfterPublish(
  host: {
    kernel: {
      events: {
        parallel(event: "entry:after-publish", payload: Record<string, unknown>): Promise<unknown>;
      };
    };
  },
  db: unknown,
  env: ServerEnv["Bindings"],
  requestUrl: string,
  payload: { entryId: number; slug: string; title: string; type: string },
): Promise<void> {
  await host.kernel.events.parallel("entry:after-publish", {
    db: db as RinD1Database,
    env: env as unknown as Record<string, unknown>,
    siteOrigin: env.SITE_ORIGIN?.trim() || new URL(requestUrl).origin,
    ...payload,
  });
}

export async function enqueueEntryCompileBatch(
  env: ServerEnv["Bindings"],
  db: D1Database,
  tasks: ReadonlyArray<{ type: string; data: Record<string, unknown> }>,
  meta: { entryId: number; userId?: number | null },
): Promise<void> {
  if (tasks.length === 0) return;
  let job: { id: string; generation: number } | null = null;
  try {
    job = await createBackgroundJob(db, {
      type: COMPILE_TRANSLATION_TASK,
      pluginId: "entries",
      title: "adminEntries.taskCompile",
      permission: "entries:manage:own",
      dedupeKey: `entries:compile:${meta.entryId}`,
      supersedeActive: true,
      createdBy: meta.userId ?? null,
      total: tasks.length,
      status: "queued",
      cacheScope: `entry:${meta.entryId}`,
      meta: { entryId: meta.entryId },
    });
  } catch (err) {
    if (!isMissingTableError(err)) {
      console.warn("[entries] Failed to create compile background job:", err);
    }
  }
  const payloads: BackgroundTaskPayload[] = tasks.map((task) => ({
    type: task.type,
    data: task.data,
    ...(job ? { _job: { id: job.id, generation: job.generation, managed: true } } : {}),
  }));
  try {
    await enqueueTaskBatch(env, payloads);
  } catch (err) {
    if (job) {
      await finishJob(db, job.id, "failed", {
        error: err instanceof Error ? err.message : String(err),
      });
    }
    throw err;
  }
}
