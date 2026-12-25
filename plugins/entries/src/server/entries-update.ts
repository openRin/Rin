import { canManageEntry, syncEntryEmbeds } from "@openrin/blog-core";
import {
  BLOG_SETTING_KEYS,
  DEFAULT_ENTRIES_CONFIG,
  type StoredEntriesConfig,
  UpsertEntrySchema,
} from "@openrin/blog-core/contracts";
import type { EntryTranslationSnapshot } from "@openrin/blog-core/events";
import type { InferOutput, RinD1Database } from "@openrin/contracts";
import type { Router } from "@openrin/contracts/router";
import {
  isAdmin,
  parseCacheEpochFromBatchResult,
  prepareCacheEpochBumpStatement,
} from "@openrin/core";
import { prepDelete, prepInsert, prepSql, prepUpdate, sql, type TableRow } from "@openrin/db";
import { RENDER_VERSION } from "@openrin/markdown/text";
import type { PluginRuntimeContext } from "@openrin/plugin-kernel/server";
import type { ServerEnv } from "@openrin/server";
import { AppError, validateJson } from "@openrin/server/errors";
import { requireTaskQueue } from "@openrin/server/task-queue";
import { parseIdParam, safeJsonParse } from "@openrin/server/utils";
import { captureEntryWrites } from "../provenance.ts";
import { buildCompileTaskPayload } from "./entries-create.ts";
import {
  computeNextPinnedAt,
  emitAfterPublish,
  enqueueEntryCompileBatch,
  isUniqueSlugError,
  resolveEntryRefLabel,
  runEntryWriteWithSchemaFallback,
} from "./entries-shared.ts";
import { extractFirstCoverImage } from "./entry-meta.ts";
import { hashEntryPassword } from "./entry-password.ts";
import { computeContentHash } from "./translation-compile-constants.ts";

type Input = InferOutput<typeof UpsertEntrySchema>;
type Entry = TableRow<"entries">;
type Translation = TableRow<"entry_translations">;
type StoredTranslation = EntryTranslationSnapshot &
  Pick<Translation, "id" | "ai_summary" | "sort_order" | "rendered_html" | "render_version">;

async function readEntry(
  db: D1Database,
  id: number,
  requestedSlug: string,
  checkAutoCover: boolean,
) {
  const reads = [
    prepSql(db, sql`SELECT * FROM entries WHERE id = ${id}`),
    prepSql(
      db,
      sql`SELECT id, locale, title, summary, ai_summary, sort_order, content_md AS contentMd,
      rendered_html, render_version FROM entry_translations WHERE entry_id = ${id}`,
    ),
  ];
  const conflictIdx = !requestedSlug ? reads.length : -1;
  if (!requestedSlug) {
    reads.push(prepSql(db, sql`SELECT id FROM entries WHERE slug = ${String(id)} AND id != ${id}`));
  }
  const configIdx = checkAutoCover ? reads.length : -1;
  if (checkAutoCover) {
    reads.push(
      prepSql(
        db,
        sql`SELECT value_json FROM site_settings WHERE key = ${BLOG_SETTING_KEYS.ENTRIES_CONFIG} LIMIT 1`,
      ),
    );
  }
  const results = await db.batch(reads);
  const old = results[0]?.results[0] as Entry | undefined;
  if (!old) throw new AppError("NOT_FOUND", 404, "entries.notFound");
  const conflict = conflictIdx >= 0 ? results[conflictIdx] : undefined;
  const slug = requestedSlug || (conflict?.results.length ? `post-${id}` : String(id));
  const rawCfg =
    configIdx >= 0
      ? (results[configIdx]?.results[0] as { value_json?: string } | undefined)?.value_json
      : undefined;
  const autoCoverEnabled =
    checkAutoCover &&
    safeJsonParse<Partial<StoredEntriesConfig>>(rawCfg, DEFAULT_ENTRIES_CONFIG)
      .autoCoverFromContent === true;
  return { old, slug, rows: results[1]!.results as StoredTranslation[], autoCoverEnabled };
}

function changedFields<T extends object>(row: T, values: Partial<T>) {
  const patch: Partial<T> = {};
  for (const key in values) {
    if (values[key] !== undefined && values[key] !== (row[key] ?? null)) patch[key] = values[key];
  }
  return patch;
}

async function entryPatch(old: Entry, input: Input, slug: string, now: string) {
  let hash = old.password_hash;
  if (input.password !== undefined) {
    hash = input.password ? await hashEntryPassword(input.password) : null;
  }
  const hint = input.passwordHint === undefined ? old.password_hint : input.passwordHint;
  const requestedPublishedAt =
    input.publishedAt === undefined ? old.published_at : input.publishedAt;
  const nextPublishedAt =
    input.status === "published" ? (requestedPublishedAt ?? now) : requestedPublishedAt;
  // SELECT * distinguishes an unmigrated column from a nullable timestamp.
  const pinnedAt =
    old.pinned_at === undefined
      ? undefined
      : computeNextPinnedAt(input.pinned, old.pinned, old.pinned_at, now);
  return {
    publishedAt: nextPublishedAt,
    patch: changedFields(old, {
      slug,
      type: input.type,
      status: input.status,
      pinned: Number(input.pinned),
      pinned_at: pinnedAt,
      listed: Number(input.listed),
      cover_image: input.coverImage,
      published_at: nextPublishedAt,
      password_hash: hash,
      password_hint: hash ? hint || null : null,
      allow_raw_html:
        old.allow_raw_html === undefined
          ? undefined
          : Number(input.allowRawHtml ?? old.allow_raw_html),
    }),
  };
}

function planTranslations(
  db: D1Database,
  id: number,
  rows: StoredTranslation[],
  next: Input["translations"],
  rawChanged: boolean,
  disablingRawHtml: boolean,
  now: string,
) {
  const remaining = new Map(rows.map((row) => [row.locale, row]));
  const statements: D1PreparedStatement[] = [];
  const pending: Input["translations"] = [];
  let listChanged = false;
  let searchChanged = false;
  let embedsChanged = false;
  for (const [index, tr] of next.entries()) {
    const { locale, title, summary, contentMd } = tr;
    const prev = remaining.get(locale);
    remaining.delete(locale);
    const meta = {
      title,
      summary,
      sort_order: index,
      ai_summary: tr.aiSummary === undefined ? undefined : tr.aiSummary?.trim() || null,
    };
    const patch: Partial<Translation> = prev ? changedFields(prev, meta) : meta;
    const metaChanged = Object.keys(patch).length > 0;
    const bodyChanged = prev?.contentMd !== contentMd;
    listChanged ||= metaChanged;
    searchChanged ||= patch.title !== undefined || patch.summary !== undefined || bodyChanged;
    if (bodyChanged) {
      patch.content_md = contentMd;
      embedsChanged ||= contentMd.includes("[[") || Boolean(prev?.contentMd.includes("[["));
    }
    const html = tr.renderedHtml?.trim();
    const compile =
      !prev ||
      rawChanged ||
      bodyChanged ||
      prev.render_version < RENDER_VERSION ||
      (!prev.rendered_html && !!contentMd) ||
      (!!html && html !== prev.rendered_html);
    if (!compile && !metaChanged) continue;
    if (compile) {
      pending.push(tr);
      patch.render_version = 0;
      if (disablingRawHtml) {
        patch.rendered_html = "";
        patch.toc_json = "[]";
        patch.plain_text = "";
      }
    }
    patch.updated_at = now;
    statements.push(
      prev
        ? prepUpdate(db, "entry_translations", patch, { entry_id: id, id: prev.id })
        : prepInsert(db, "entry_translations", { ...patch, entry_id: id, locale }),
    );
  }
  for (const row of remaining.values()) {
    embedsChanged ||= row.contentMd.includes("[[");
    statements.push(prepDelete(db, "entry_translations", { entry_id: id, id: row.id }));
  }
  return {
    statements,
    pending,
    embedsChanged,
    localesChanged: remaining.size > 0 || next.length !== rows.length,
    listChanged: listChanged || remaining.size > 0,
    searchChanged: searchChanged || remaining.size > 0,
  };
}

export function registerEntryUpdateRoute(
  app: Router<ServerEnv>,
  _emit?: PluginRuntimeContext["emit"],
): void {
  app.put("/:id", validateJson(UpsertEntrySchema, "entries.invalidUpdatePayload"), async (c) => {
    const id = parseIdParam(c, "id", "entries.invalidId");
    const user = c.get("user")!;
    const db = c.get("db");
    const input = c.req.valid<Input>("json");
    const { translations, type, status, pluginMeta } = input;
    const explicitCover = input.coverImage?.trim() || null;
    const settingPassword = typeof input.password === "string" && input.password.length > 0;
    const candidateCover =
      explicitCover || settingPassword ? null : extractFirstCoverImage(translations);
    const { old, slug, rows, autoCoverEnabled } = await readEntry(
      db,
      id,
      input.slug,
      Boolean(candidateCover),
    );
    const willBeProtected =
      input.password !== undefined ? Boolean(input.password) : Boolean(old.password_hash);
    const resolvedCoverImage =
      !explicitCover && !old.cover_image && !willBeProtected && candidateCover && autoCoverEnabled
        ? candidateCover
        : explicitCover;
    const writeBody = { ...input, coverImage: resolvedCoverImage };
    if (!canManageEntry(user, old.author_id)) {
      throw new AppError("FORBIDDEN", 403, "entries.notOwner");
    }
    if ((old.allow_raw_html || input.allowRawHtml) && !isAdmin(user.role)) {
      throw new AppError("FORBIDDEN", 403, "entries.rawHtmlAdminOnly");
    }
    if (old.allow_raw_html === undefined && input.allowRawHtml) {
      throw new AppError("BAD_REQUEST", 400, "entries.rawHtmlMigrationRequired");
    }

    const nowIso = new Date().toISOString();
    const { patch, publishedAt } = await entryPatch(old, writeBody, slug, nowIso);
    const rawChanged = patch.allow_raw_html !== undefined;
    const disablingRawHtml = rawChanged && patch.allow_raw_html === 0;
    const plan = planTranslations(db, id, rows, translations, rawChanged, disablingRawHtml, nowIso);
    if (plan.pending.length) requireTaskQueue(c.env);
    const statements = [
      prepUpdate(db, "entries", { ...patch, updated_at: nowIso }, { id }),
      ...plan.statements,
    ];
    const host = c.get("pluginHost");
    const event = {
      db: db as unknown as RinD1Database,
      entryId: id,
      ...(pluginMeta ? { pluginMeta } : {}),
    };
    if (host) {
      const batch = { ...event, statements, nowIso };
      try {
        await host.kernel.events.serial("entry:before-update", {
          ...batch,
          env: c.env as unknown as Record<string, unknown>,
          actorId: user.id,
          previousTranslations: rows,
          nextTranslations: translations,
        });
      } catch (err) {
        console.error("[entries] entry:before-update failed", err);
      }
      await host.kernel.events.serial("entry:write-batch", {
        ...batch,
        isNew: false,
        body: writeBody,
        previousCategoryId: old.category_id,
      });
    }

    const wasPublished = old.status === "published";
    const published = status === "published";
    const bumpEpoch = wasPublished || published;
    if (bumpEpoch) statements.push(prepareCacheEpochBumpStatement(db, nowIso));
    const finishWrites = captureEntryWrites(c.get("writeProvenance"));
    const results = await runEntryWriteWithSchemaFallback(
      c.get("rawDb"),
      () => db.batch(statements),
      (err) => {
        if (isUniqueSlugError(err)) {
          throw new AppError("CONFLICT", 409, "entries.slugExists", { params: { slug } });
        }
        throw err;
      },
    );
    const cacheEpoch = bumpEpoch ? parseCacheEpochFromBatchResult(results.at(-1)) : undefined;

    if (plan.embedsChanged) {
      const texts = translations.map((tr) => tr.contentMd);
      await syncEntryEmbeds(db, id, texts);
    }
    const affectsListed =
      (wasPublished && Boolean(old.listed)) || (published && Boolean(input.listed));
    finishWrites([id], bumpEpoch ? [id] : [], affectsListed ? [id] : []);
    if (affectsListed && plan.localesChanged)
      c.get("writeProvenance")?.mutatedTags.add("entries:list");
    const tasks = await Promise.all(
      plan.pending.map(async (tr) => {
        const hash = await computeContentHash(tr.contentMd);
        const { type, data } = buildCompileTaskPayload(id, tr, hash);
        return { type, data };
      }),
    );
    await enqueueEntryCompileBatch(c.env, c.get("rawDb"), tasks, { entryId: id, userId: user.id });

    if (host) {
      const skipFtsSync = wasPublished === published && (!published || !plan.searchChanged);
      const updated = { ...event, slug, type, status, skipFtsSync };
      await host.kernel.events.parallel("entry:after-update", updated);
      if (published && !wasPublished) {
        await emitAfterPublish(host, db, c.env, c.req.url, {
          entryId: id,
          slug,
          type,
          title: resolveEntryRefLabel(translations, slug),
        });
      }
    }
    const categoryChanged =
      input.categoryId !== undefined && input.categoryId !== (old.category_id ?? null);
    const hasPluginMeta = Boolean(pluginMeta && Object.keys(pluginMeta).length > 0);
    const hasNonRawPatch = Object.keys(patch).some((key) => key !== "allow_raw_html");
    if (
      published &&
      tasks.length &&
      !plan.listChanged &&
      !hasNonRawPatch &&
      !categoryChanged &&
      !c.get("writeProvenance")?.structuralTables.size &&
      !hasPluginMeta
    ) {
      c.header("X-Rin-Task-Defer-Mirror", "1");
    }
    return c.json({
      id,
      slug,
      type,
      previousType: old.type,
      publishedAt,
      coverImage: resolvedCoverImage,
      ...(cacheEpoch !== undefined ? { cacheEpoch } : {}),
    });
  });
}
