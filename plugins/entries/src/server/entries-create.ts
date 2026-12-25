import { isMissingAllowRawHtmlColumnError, syncEntryEmbeds } from "@openrin/blog-core";
import {
  BLOG_SETTING_KEYS,
  DEFAULT_ENTRIES_CONFIG,
  type StoredEntriesConfig,
  UpsertEntrySchema,
} from "@openrin/blog-core/contracts";
import type { InferOutput, RinD1Database } from "@openrin/contracts";
import type { Router } from "@openrin/contracts/router";
import {
  hasPermission,
  isAdmin,
  parseCacheEpochFromBatchResult,
  prepareCacheEpochBumpStatement,
} from "@openrin/core";
import type { PluginRuntimeContext } from "@openrin/plugin-kernel/server";
import type { ServerEnv } from "@openrin/server";
import { AppError, validateJson } from "@openrin/server/errors";
import { requireTaskQueue } from "@openrin/server/task-queue";
import { safeJsonParse } from "@openrin/server/utils";
import { captureEntryWrites } from "../provenance.ts";
import {
  DEFAULT_FEATURES_JSON,
  emitAfterPublish,
  enqueueEntryCompileBatch,
  isUniqueSlugError,
  resolveEntryRefLabel,
  runWithPinnedAtFallback,
} from "./entries-shared.ts";
import { extractFirstCoverImage } from "./entry-meta.ts";
import { hashEntryPassword } from "./entry-password.ts";
import {
  COMPILE_TRANSLATION_TASK,
  computeContentHash,
  MAX_INLINE_QUEUE_HTML_BYTES,
  utf8ByteLength,
} from "./translation-compile-constants.ts";

export function buildCompileTaskPayload(
  entryId: number,
  tr: InferOutput<typeof UpsertEntrySchema>["translations"][number],
  contentHash?: string,
): {
  type: string;
  data: Record<string, unknown>;
  hasOversizedHtml: boolean;
  incomingHtml: string;
} {
  const incomingHtml = tr.renderedHtml?.trim() ?? "";
  const baseData: Record<string, unknown> = {
    entryId,
    locale: tr.locale,
    ...(contentHash ? { contentHash } : {}),
  };
  let hasOversizedHtml = false;
  let data = baseData;
  if (incomingHtml) {
    const inlineData: Record<string, unknown> = {
      ...baseData,
      renderedHtml: tr.renderedHtml,
      toc: tr.toc,
      features: tr.features,
      renderVersion: tr.renderVersion,
      renderMode: tr.renderMode,
    };
    hasOversizedHtml =
      utf8ByteLength(incomingHtml) > MAX_INLINE_QUEUE_HTML_BYTES ||
      utf8ByteLength(JSON.stringify(inlineData)) > MAX_INLINE_QUEUE_HTML_BYTES;
    if (!hasOversizedHtml) {
      data = inlineData;
    }
  }
  return {
    hasOversizedHtml,
    incomingHtml,
    type: COMPILE_TRANSLATION_TASK,
    data,
  };
}

export function registerEntryCreateRoute(
  app: Router<ServerEnv>,
  _emit?: PluginRuntimeContext["emit"],
): void {
  app.post("/", validateJson(UpsertEntrySchema, "entries.invalidPayload"), async (c) => {
    const user = c.get("user")!;
    if (!hasPermission(user.role, "entries:manage:own", { isOwner: true })) {
      throw new AppError("FORBIDDEN", 403, "entries.missingCreatePermission");
    }

    const db = c.get("db");
    const input = c.req.valid<InferOutput<typeof UpsertEntrySchema>>("json");
    const rawSlug = input.slug?.trim() ?? "";
    const pendingSlug = rawSlug || `__pending_${crypto.randomUUID()}`;
    const nowIso = new Date().toISOString();
    const requestedPublishedAt = input.publishedAt ?? null;
    const publishedAt =
      input.status === "published" ? (requestedPublishedAt ?? nowIso) : requestedPublishedAt;

    const rawPassword =
      typeof input.password === "string" && input.password.length > 0 ? input.password : null;
    const passwordHash = rawPassword ? await hashEntryPassword(rawPassword) : null;
    const passwordHint = passwordHash ? input.passwordHint?.trim() || null : null;
    const allowRawHtml = Boolean(input.allowRawHtml);
    if (allowRawHtml && !isAdmin(user.role)) {
      throw new AppError("FORBIDDEN", 403, "entries.rawHtmlAdminOnly");
    }

    requireTaskQueue(c.env);

    const explicitCover = input.coverImage?.trim() || null;
    const candidateCover =
      explicitCover || passwordHash !== null ? null : extractFirstCoverImage(input.translations);
    let resolvedCoverImage = explicitCover;
    if (candidateCover) {
      const cfgRow = await db
        .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
        .bind(BLOG_SETTING_KEYS.ENTRIES_CONFIG)
        .first<{ value_json?: string }>();
      const cfg = safeJsonParse<Partial<StoredEntriesConfig>>(
        cfgRow?.value_json,
        DEFAULT_ENTRIES_CONFIG,
      );
      if (cfg.autoCoverFromContent === true) resolvedCoverImage = candidateCover;
    }
    const writeBody = { ...input, coverImage: resolvedCoverImage };

    const buildEntryInsert = (includePinnedAt: boolean) => {
      const entryCols = [
        "slug",
        "type",
        "status",
        "author_id",
        "cover_image",
        "pinned",
        ...(includePinnedAt ? ["pinned_at"] : []),
        "listed",
        ...(allowRawHtml ? ["allow_raw_html"] : []),
        ...(passwordHash !== null ? ["password_hash", "password_hint"] : []),
        "published_at",
        "created_at",
        "updated_at",
      ];
      const entryVals: unknown[] = [
        pendingSlug,
        input.type,
        input.status,
        user.id,
        resolvedCoverImage,
        input.pinned ? 1 : 0,
        ...(includePinnedAt ? [input.pinned ? nowIso : null] : []),
        input.listed ? 1 : 0,
        ...(allowRawHtml ? [1] : []),
        ...(passwordHash !== null ? [passwordHash, passwordHint] : []),
        publishedAt,
        nowIso,
        nowIso,
      ];
      return db
        .prepare(
          `INSERT INTO entries (${entryCols.join(", ")}) VALUES (${entryCols.map(() => "?").join(", ")}) RETURNING id, type, status`,
        )
        .bind(...entryVals);
    };
    const writeStmts: D1PreparedStatement[] = [buildEntryInsert(true)];

    for (const [sortOrder, tr] of input.translations.entries()) {
      writeStmts.push(
        db
          .prepare(
            "INSERT INTO entry_translations (entry_id, locale, title, summary, ai_summary, content_md, rendered_html, toc_json, features_json, render_version, render_mode, plain_text, sort_order, updated_at) SELECT id, ?, ?, ?, ?, ?, '', '[]', ?, 0, 'edge-fallback', '', ?, ? FROM entries WHERE slug = ? LIMIT 1",
          )
          .bind(
            tr.locale,
            tr.title,
            tr.summary,
            tr.aiSummary?.trim() || null,
            tr.contentMd,
            DEFAULT_FEATURES_JSON,
            sortOrder,
            nowIso,
            pendingSlug,
          ),
      );
    }

    const host = c.get("pluginHost");
    if (host) {
      await host.kernel.events.serial("entry:write-batch", {
        db: db as unknown as RinD1Database,
        entryId: 0,
        entrySlug: pendingSlug,
        isNew: true,
        body: writeBody as unknown as Record<string, unknown>,
        ...(input.pluginMeta ? { pluginMeta: input.pluginMeta } : {}),
        nowIso,
        statements: writeStmts,
      });
    }

    const slugUpdateIdx = !rawSlug ? writeStmts.length : -1;
    if (!rawSlug) {
      writeStmts.push(
        db
          .prepare(
            "UPDATE entries SET slug = CASE WHEN EXISTS(SELECT 1 FROM entries e2 WHERE e2.slug = CAST(entries.id AS TEXT) AND e2.id != entries.id) THEN 'post-' || entries.id ELSE CAST(entries.id AS TEXT) END WHERE slug = ? RETURNING slug",
          )
          .bind(pendingSlug),
      );
    }
    const isPublished = input.status === "published";
    if (isPublished) {
      writeStmts.push(prepareCacheEpochBumpStatement(db, nowIso));
    }

    const finishWrites = captureEntryWrites(c.get("writeProvenance"));
    const batchResults = await runWithPinnedAtFallback(
      (includePinnedAt) => {
        if (!includePinnedAt) writeStmts[0] = buildEntryInsert(false);
        return db.batch(writeStmts);
      },
      (err) => {
        if (allowRawHtml && isMissingAllowRawHtmlColumnError(err)) {
          throw new AppError("BAD_REQUEST", 400, "entries.rawHtmlMigrationRequired");
        }
        if (rawSlug && isUniqueSlugError(err)) {
          throw new AppError("CONFLICT", 409, "entries.slugExists", {
            params: { slug: rawSlug },
          });
        }
        throw err;
      },
      c.get("rawDb"),
    );

    const createdRow = batchResults[0]?.results?.[0] as
      | { id: number; type: string; status: string }
      | undefined;
    if (!createdRow) {
      throw AppError.raw("INTERNAL_ERROR", 500, "Failed to create entry");
    }
    const createdId = Number(createdRow.id);
    const createdType = createdRow.type;
    const createdStatus = createdRow.status;
    const finalSlug = rawSlug
      ? rawSlug
      : ((batchResults[slugUpdateIdx]?.results?.[0] as { slug?: string } | undefined)?.slug ??
        String(createdId));
    const cacheEpoch = isPublished
      ? parseCacheEpochFromBatchResult(
          batchResults[batchResults.length - 1] as D1Result<{ value_json?: string }>,
        )
      : undefined;

    const compileTasks = await Promise.all(
      input.translations.map(async (tr) => {
        const contentHash = await computeContentHash(tr.contentMd);
        const task = buildCompileTaskPayload(createdId, tr, contentHash);
        return { type: task.type, data: task.data };
      }),
    );
    await syncEntryEmbeds(
      db,
      createdId,
      input.translations.map((tr) => tr.contentMd),
    );
    const isListed = isPublished && Boolean(input.listed);
    finishWrites([createdId], isPublished ? [createdId] : [], isListed ? [createdId] : []);
    if (compileTasks.length > 0) {
      await enqueueEntryCompileBatch(c.env, c.get("rawDb"), compileTasks, {
        entryId: createdId,
        userId: user.id,
      });
    }

    if (host) {
      await host.kernel.events.parallel("entry:after-create", {
        db: db as unknown as RinD1Database,
        entryId: createdId,
        slug: finalSlug,
        type: createdType,
        status: createdStatus,
        ...(input.pluginMeta ? { pluginMeta: input.pluginMeta } : {}),
      });
      if (createdStatus === "published") {
        await emitAfterPublish(host, db, c.env, c.req.url, {
          entryId: createdId,
          slug: finalSlug,
          title: resolveEntryRefLabel(input.translations, finalSlug),
          type: createdType,
        });
      }
    }

    return c.json(
      {
        id: createdId,
        slug: finalSlug,
        type: createdType,
        publishedAt,
        coverImage: resolvedCoverImage,
        ...(cacheEpoch !== undefined ? { cacheEpoch } : {}),
      },
      201,
    );
  });
}
