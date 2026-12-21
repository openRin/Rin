import { canManageEntry, syncEntryEmbeds } from "@openrin/blog-core";
import { UpsertEntrySchema } from "@openrin/blog-core/contracts";
import type { InferOutput, RinD1Database, SupportedLocale } from "@openrin/contracts";
import type { Router } from "@openrin/contracts/router";
import { parseCacheEpochFromBatchResult, prepareCacheEpochBumpStatement } from "@openrin/core";
import { prepUpdate } from "@openrin/db";
import { RENDER_VERSION } from "@openrin/markdown/text";
import type { PluginRuntimeContext } from "@openrin/plugin-kernel/server";
import type { ServerEnv } from "@openrin/server";
import { resourceCacheScope, setCacheScope } from "@openrin/server/cache-scope";
import { AppError, validateJson } from "@openrin/server/errors";
import { requireTaskQueue } from "@openrin/server/task-queue";
import { parseIdParam } from "@openrin/server/utils";
import { buildCompileTaskPayload } from "./entries-create.ts";
import {
  computeNextPinnedAt,
  DEFAULT_FEATURES_JSON,
  emitAfterPublish,
  enqueueEntryCompileBatch,
  isUniqueSlugError,
  resolveEntryRefLabel,
  runWithPinnedAtFallback,
} from "./entries-shared.ts";
import { hashEntryPassword } from "./entry-password.ts";
import { computeContentHash } from "./translation-compile-constants.ts";

interface ExistingEntryRow {
  id: number;
  slug: string;
  type: string;
  author_id: number;
  published_at: string | null;
  status: string;
  pinned?: number;
  pinned_at?: string | null;
  password_hash?: string | null;
}

interface PrevTranslationRow {
  locale: string;
  title: string;
  summary: string;
  content_md: string;
  rendered_html: string;
  toc_json: string;
  features_json: string;
  render_version: number;
  render_mode: string;
  plain_text: string;
  ai_summary: string | null;
  sort_order: number;
}

export function registerEntryUpdateRoute(
  app: Router<ServerEnv>,
  _emit?: PluginRuntimeContext["emit"],
): void {
  app.put("/:id", validateJson(UpsertEntrySchema, "entries.invalidUpdatePayload"), async (c) => {
    const user = c.get("user")!;
    const id = parseIdParam(c, "id", "entries.invalidId");
    const db = c.get("db");
    const input = c.req.valid<InferOutput<typeof UpsertEntrySchema>>("json");
    const rawSlug = input.slug?.trim() ?? "";
    const idSlug = String(id);

    const preStmts: D1PreparedStatement[] = [
      db.prepare("SELECT * FROM entries WHERE id = ? LIMIT 1").bind(id),
      db
        .prepare(
          "SELECT locale, title, summary, content_md, rendered_html, toc_json, features_json, render_version, render_mode, plain_text, ai_summary, sort_order FROM entry_translations WHERE entry_id = ?",
        )
        .bind(id),
    ];
    if (!rawSlug) {
      preStmts.push(
        db
          .prepare("SELECT 1 AS taken FROM entries WHERE slug = ? AND id != ? LIMIT 1")
          .bind(idSlug, id),
      );
    }

    const preResults = await db.batch(preStmts);
    const existing = (preResults[0]?.results?.[0] ?? null) as ExistingEntryRow | null;
    if (!existing) {
      throw new AppError("NOT_FOUND", 404, "entries.notFound");
    }
    if (!canManageEntry(user, existing.author_id)) {
      throw new AppError("FORBIDDEN", 403, "entries.notOwner");
    }

    const idTaken = Boolean(preResults[2]?.results?.[0]);
    const nextSlug = rawSlug
      ? rawSlug
      : existing.slug === idSlug || !idTaken
        ? idSlug
        : `post-${id}`;

    const prevTranslations = (preResults[1]?.results ?? []) as PrevTranslationRow[];
    const prevByLocale = new Map(prevTranslations.map((t) => [t.locale, t]));

    const nowIso = new Date().toISOString();
    const publishedAt =
      input.status === "published"
        ? (input.publishedAt ?? existing.published_at ?? nowIso)
        : (input.publishedAt ?? existing.published_at);

    const passwordUpdates: { password_hash?: string | null; password_hint?: string | null } = {};
    if (input.password === null || input.password === "") {
      passwordUpdates.password_hash = null;
      passwordUpdates.password_hint = null;
    } else if (typeof input.password === "string" && input.password.length > 0) {
      passwordUpdates.password_hash = await hashEntryPassword(input.password);
      if (input.passwordHint !== undefined) {
        passwordUpdates.password_hint = input.passwordHint?.trim() || null;
      }
    } else if (input.passwordHint !== undefined) {
      passwordUpdates.password_hint = existing.password_hash
        ? input.passwordHint?.trim() || null
        : null;
    }

    const nextPinned = Boolean(input.pinned);
    const nextPinnedAt = computeNextPinnedAt(
      nextPinned,
      existing.pinned,
      existing.pinned_at,
      nowIso,
    );

    const buildEntryUpdate = (includePinnedAt: boolean) =>
      prepUpdate(
        db,
        "entries",
        {
          slug: nextSlug,
          type: input.type,
          status: input.status,
          cover_image: input.coverImage ?? null,
          pinned: nextPinned ? 1 : 0,
          ...(includePinnedAt ? { pinned_at: nextPinnedAt } : {}),
          listed: input.listed ? 1 : 0,
          ...passwordUpdates,
          published_at: publishedAt,
          updated_at: nowIso,
        },
        { id },
      );

    const writeStmts: D1PreparedStatement[] = [buildEntryUpdate(true)];

    const nextLocaleSet = new Set(input.translations.map((tr) => tr.locale));
    const removedLocales = prevTranslations
      .map((tr) => tr.locale)
      .filter((loc) => !nextLocaleSet.has(loc as SupportedLocale));
    if (removedLocales.length > 0) {
      writeStmts.push(
        db
          .prepare(
            `DELETE FROM entry_translations WHERE entry_id = ? AND locale IN (${removedLocales.map(() => "?").join(", ")})`,
          )
          .bind(id, ...removedLocales),
      );
    }

    const compileTasks: Array<{ type: string; data: Record<string, unknown> }> = [];
    let anySearchableChanged = removedLocales.length > 0;
    for (const [sortOrder, tr] of input.translations.entries()) {
      const prev = prevByLocale.get(tr.locale);
      const aiSummary =
        tr.aiSummary !== undefined ? tr.aiSummary?.trim() || null : (prev?.ai_summary ?? null);
      const incomingHtml = tr.renderedHtml?.trim() ?? "";
      const isUnchanged = Boolean(
        prev &&
          prev.render_version >= RENDER_VERSION &&
          tr.contentMd === prev.content_md &&
          (prev.rendered_html.trim().length > 0 || tr.contentMd.trim().length === 0) &&
          (!incomingHtml || incomingHtml === prev.rendered_html),
      );
      if (
        !prev ||
        prev.title !== tr.title ||
        prev.summary !== tr.summary ||
        prev.content_md !== tr.contentMd
      ) {
        anySearchableChanged = true;
      }

      if (
        isUnchanged &&
        prev &&
        prev.title === tr.title &&
        prev.summary === tr.summary &&
        (prev.ai_summary ?? null) === aiSummary &&
        prev.sort_order === sortOrder
      ) {
        continue;
      }

      let renderedHtml: string;
      let renderVersion: number;
      if (isUnchanged && prev) {
        renderedHtml = prev.rendered_html;
        renderVersion = prev.render_version;
      } else {
        requireTaskQueue(c.env);
        const contentHash = await computeContentHash(tr.contentMd);
        const task = buildCompileTaskPayload(id, tr, contentHash);
        renderedHtml = prev?.rendered_html ?? "";
        renderVersion = 0;
        compileTasks.push({ type: task.type, data: task.data });
      }
      writeStmts.push(
        db
          .prepare(
            `INSERT INTO entry_translations (entry_id, locale, title, summary, ai_summary, content_md, rendered_html, toc_json, features_json, render_version, render_mode, plain_text, sort_order, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(entry_id, locale) DO UPDATE SET
               title = excluded.title,
               summary = excluded.summary,
               ai_summary = excluded.ai_summary,
               content_md = excluded.content_md,
               rendered_html = excluded.rendered_html,
               toc_json = excluded.toc_json,
               features_json = excluded.features_json,
               render_version = excluded.render_version,
               render_mode = excluded.render_mode,
               plain_text = excluded.plain_text,
               sort_order = excluded.sort_order,
               updated_at = excluded.updated_at`,
          )
          .bind(
            id,
            tr.locale,
            tr.title,
            tr.summary,
            aiSummary,
            tr.contentMd,
            renderedHtml,
            prev?.toc_json ?? "[]",
            prev?.features_json ?? DEFAULT_FEATURES_JSON,
            renderVersion,
            prev?.render_mode ?? "edge-fallback",
            prev?.plain_text ?? "",
            sortOrder,
            nowIso,
          ),
      );
    }

    const host = c.get("pluginHost");
    if (host) {
      try {
        await host.kernel.events.serial("entry:before-update", {
          db: db as unknown as RinD1Database,
          env: c.env as unknown as Record<string, unknown>,
          entryId: id,
          actorId: user.id,
          nowIso,
          statements: writeStmts,
          previousTranslations: prevTranslations.map((tr) => ({
            locale: tr.locale,
            title: tr.title,
            summary: tr.summary,
            contentMd: tr.content_md,
          })),
          nextTranslations: input.translations.map((tr) => ({
            locale: tr.locale,
            title: tr.title,
            summary: tr.summary,
            contentMd: tr.contentMd,
          })),
        });
      } catch (err) {
        console.error("[entries] entry:before-update hook error:", err);
      }
      await host.kernel.events.serial("entry:write-batch", {
        db: db as unknown as RinD1Database,
        entryId: id,
        isNew: false,
        body: input as unknown as Record<string, unknown>,
        nowIso,
        statements: writeStmts,
      });
    }
    const affectsPublicCache = existing.status === "published" || input.status === "published";
    if (affectsPublicCache) {
      writeStmts.push(prepareCacheEpochBumpStatement(db, nowIso));
    }

    const batchResults = await runWithPinnedAtFallback(
      (includePinnedAt) => {
        if (!includePinnedAt) writeStmts[0] = buildEntryUpdate(false);
        return db.batch(writeStmts);
      },
      (err) => {
        if (isUniqueSlugError(err)) {
          throw new AppError("CONFLICT", 409, "entries.slugExists", {
            params: { slug: nextSlug },
          });
        }
        throw err;
      },
    );

    const cacheEpoch = affectsPublicCache
      ? parseCacheEpochFromBatchResult(
          batchResults[batchResults.length - 1] as D1Result<{ value_json?: string }>,
        )
      : undefined;

    await syncEntryEmbeds(
      db,
      id,
      input.translations.map((tr) => tr.contentMd),
    );
    if (compileTasks.length > 0) {
      await enqueueEntryCompileBatch(c.env, c.get("rawDb"), compileTasks, {
        entryId: id,
        userId: user.id,
      });
    }

    const skipFtsSync =
      !affectsPublicCache || (!anySearchableChanged && existing.status === input.status);
    if (host) {
      await host.kernel.events.parallel("entry:after-update", {
        db: db as unknown as RinD1Database,
        entryId: id,
        slug: nextSlug,
        type: input.type,
        status: input.status,
        skipFtsSync,
      });
      if (input.status === "published" && existing.status !== "published") {
        await emitAfterPublish(host, db, c.env, c.req.url, {
          entryId: id,
          slug: nextSlug,
          title: resolveEntryRefLabel(input.translations, nextSlug),
          type: input.type,
        });
      }
    }

    const deferStaticSync =
      compileTasks.length > 0 && input.status === "published" && Boolean(c.env.SITE_ORIGIN?.trim());
    setCacheScope(
      c,
      input.status === "published" || existing.status === "published"
        ? resourceCacheScope("entry", id)
        : "none",
      { deferStaticSync },
    );
    return c.json({
      id,
      slug: nextSlug,
      type: input.type,
      previousType: existing.type,
      ...(cacheEpoch !== undefined ? { cacheEpoch } : {}),
    });
  });
}
