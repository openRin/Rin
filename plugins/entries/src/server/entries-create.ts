import { UpsertEntrySchema } from "@openrin/blog-core/contracts";
import { isMissingPinnedAtColumnError } from "@openrin/blog-core/fast-reader";
import type { InferOutput, RinD1Database } from "@openrin/contracts";
import type { Router } from "@openrin/contracts/router";
import {
  hasPermission,
  parseCacheEpochFromBatchResult,
  prepareCacheEpochBumpStatement,
} from "@openrin/core";
import type { PluginRuntimeContext } from "@openrin/plugin-kernel/server";
import type { ServerEnv } from "@openrin/server";
import { resourceCacheScope, setCacheScope } from "@openrin/server/cache-scope";
import { AppError, validateJson } from "@openrin/server/errors";
import { enqueueTaskBatch, requireTaskQueue } from "@openrin/server/task-queue";
import { hashEntryPassword } from "./entry-password.ts";
import {
  COMPILE_TRANSLATION_TASK,
  MAX_INLINE_QUEUE_HTML_BYTES,
} from "./translation-compile-constants.ts";

export function isUniqueSlugError(err: unknown): boolean {
  return err instanceof Error && /UNIQUE constraint failed/i.test(err.message);
}

export function buildCompileTaskPayload(
  entryId: number,
  tr: InferOutput<typeof UpsertEntrySchema>["translations"][number],
): {
  type: string;
  data: Record<string, unknown>;
  hasOversizedHtml: boolean;
  incomingHtml: string;
} {
  const incomingHtml = tr.renderedHtml?.trim() ?? "";
  const hasOversizedHtml = incomingHtml.length > MAX_INLINE_QUEUE_HTML_BYTES;
  return {
    hasOversizedHtml,
    incomingHtml,
    type: COMPILE_TRANSLATION_TASK,
    data: {
      entryId,
      locale: tr.locale,
      ...(incomingHtml
        ? hasOversizedHtml
          ? {
              useStoredHtml: true,
              toc: tr.toc,
              features: tr.features,
              renderVersion: tr.renderVersion,
              renderMode: tr.renderMode,
            }
          : {
              renderedHtml: tr.renderedHtml,
              toc: tr.toc,
              features: tr.features,
              renderVersion: tr.renderVersion,
              renderMode: tr.renderMode,
            }
        : {}),
    },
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
    const publishedAt =
      input.status === "published" ? (input.publishedAt ?? nowIso) : input.publishedAt;

    const rawPassword =
      typeof input.password === "string" && input.password.length > 0 ? input.password : null;
    const passwordHash = rawPassword ? await hashEntryPassword(rawPassword) : null;
    const passwordHint = passwordHash ? input.passwordHint?.trim() || null : null;

    requireTaskQueue(c.env);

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
        input.coverImage ?? null,
        input.pinned ? 1 : 0,
        ...(includePinnedAt ? [input.pinned ? nowIso : null] : []),
        input.listed ? 1 : 0,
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

    const defaultFeaturesJson = JSON.stringify({
      hasCode: false,
      hasMath: false,
      hasMermaid: false,
      hasImages: false,
    });

    for (const [sortOrder, tr] of input.translations.entries()) {
      const incomingHtml = tr.renderedHtml?.trim() ?? "";
      const hasOversizedHtml = incomingHtml.length > MAX_INLINE_QUEUE_HTML_BYTES;
      writeStmts.push(
        db
          .prepare(
            "INSERT INTO entry_translations (entry_id, locale, title, summary, ai_summary, content_md, rendered_html, toc_json, features_json, render_version, render_mode, plain_text, sort_order, updated_at) SELECT id, ?, ?, ?, ?, ?, ?, '[]', ?, 0, 'edge-fallback', '', ?, ? FROM entries WHERE slug = ? LIMIT 1",
          )
          .bind(
            tr.locale,
            tr.title,
            tr.summary,
            tr.aiSummary?.trim() || null,
            tr.contentMd,
            hasOversizedHtml ? (tr.renderedHtml ?? "") : "",
            defaultFeaturesJson,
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
        body: input as unknown as Record<string, unknown>,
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
    writeStmts.push(prepareCacheEpochBumpStatement(db, nowIso));

    let batchResults: D1Result[];
    try {
      batchResults = await db.batch(writeStmts);
    } catch (err) {
      if (isMissingPinnedAtColumnError(err)) {
        writeStmts[0] = buildEntryInsert(false);
        batchResults = await db.batch(writeStmts);
      } else if (rawSlug && isUniqueSlugError(err)) {
        throw new AppError("CONFLICT", 409, "entries.slugExists", {
          params: { slug: rawSlug },
        });
      } else {
        throw err;
      }
    }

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
      : (((batchResults[slugUpdateIdx]?.results?.[0] as { slug?: string } | undefined)?.slug ??
          String(createdId)) as string);
    const cacheEpoch = parseCacheEpochFromBatchResult(
      batchResults[batchResults.length - 1] as D1Result<{ value_json?: string }>,
    );

    const compileTasks = input.translations.map((tr) => {
      const task = buildCompileTaskPayload(createdId, tr);
      return { type: task.type, data: task.data };
    });
    if (compileTasks.length > 0) {
      await enqueueTaskBatch(c.env, compileTasks);
    }

    const refLabel = input.translations.find((t) => t.title.trim())?.title.trim() || finalSlug;

    if (host) {
      await host.kernel.events.parallel("entry:after-create", {
        db: db as unknown as RinD1Database,
        entryId: createdId,
        slug: finalSlug,
        type: createdType,
        status: createdStatus,
      });
      if (createdStatus === "published") {
        await host.kernel.events.parallel("entry:after-publish", {
          db: db as unknown as RinD1Database,
          env: c.env as unknown as Record<string, unknown>,
          siteOrigin: c.env.SITE_ORIGIN?.trim() || new URL(c.req.url).origin,
          entryId: createdId,
          slug: finalSlug,
          title: refLabel,
          type: createdType,
        });
      }
    }

    const deferStaticSync =
      compileTasks.length > 0 &&
      createdStatus === "published" &&
      Boolean(c.env.SITE_ORIGIN?.trim());
    setCacheScope(
      c,
      createdStatus === "published" ? resourceCacheScope("entry", createdId) : "none",
      { deferStaticSync },
    );
    return c.json({ id: createdId, slug: finalSlug, type: createdType, cacheEpoch }, 201);
  });
}
