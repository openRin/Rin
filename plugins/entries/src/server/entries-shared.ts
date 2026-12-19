import { canManageEntry } from "@openrin/blog-core";
import { isMissingPinnedAtColumnError } from "@openrin/blog-core/fast-reader";
import type { RinD1Database } from "@openrin/contracts";
import { findOne, type TableRow } from "@openrin/db";
import type { ServerEnv } from "@openrin/server";
import { AppError } from "@openrin/server/errors";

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

export async function runWithPinnedAtFallback<T>(
  exec: (includePinnedAt: boolean) => Promise<T>,
  onError?: (err: unknown) => never,
): Promise<T> {
  try {
    return await exec(true);
  } catch (err) {
    if (isMissingPinnedAtColumnError(err)) {
      return await exec(false);
    }
    if (onError) onError(err);
    throw err;
  }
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
    hasPassword: Boolean(row.password_hash),
    passwordHint: row.password_hint ?? null,
    coverImage: row.cover_image,
    publishedAt: row.published_at,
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
