import { UpsertEntrySchema } from "@openrin/blog-core/contracts";
import type { InferOutput, RinD1Database } from "@openrin/contracts";
import type { Router } from "@openrin/contracts/router";
import {
  hasPermission,
  parseCacheEpochFromBatchResult,
  prepareCacheEpochBumpStatement,
} from "@openrin/core";
import { insertRow, prepInsert, type TableRow } from "@openrin/db";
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
  emit?: PluginRuntimeContext["emit"],
): void {
  app.post("/", validateJson(UpsertEntrySchema, "entries.invalidPayload"), async (c) => {
    const user = c.get("user")!;
    if (!hasPermission(user.role, "entries:manage:own", { isOwner: true })) {
      throw new AppError("FORBIDDEN", 403, "entries.missingCreatePermission");
    }

    const db = c.get("db");
    const input = c.req.valid<InferOutput<typeof UpsertEntrySchema>>("json");
    const rawSlug = input.slug?.trim() ?? "";
    const nowIso = new Date().toISOString();
    const publishedAt =
      input.status === "published" ? (input.publishedAt ?? nowIso) : input.publishedAt;

    const rawPassword =
      typeof input.password === "string" && input.password.length > 0 ? input.password : null;
    const passwordHash = rawPassword ? await hashEntryPassword(rawPassword) : null;
    const passwordHint = passwordHash ? input.passwordHint?.trim() || null : null;

    let created: TableRow<"entries">;
    try {
      created = await insertRow(db, "entries", {
        slug: rawSlug || `__pending_${crypto.randomUUID()}`,
        type: input.type,
        status: input.status,
        author_id: user.id,
        cover_image: input.coverImage ?? null,
        pinned: input.pinned ? 1 : 0,
        listed: input.listed ? 1 : 0,
        ...(passwordHash !== null
          ? { password_hash: passwordHash, password_hint: passwordHint }
          : {}),
        published_at: publishedAt,
        created_at: nowIso,
        updated_at: nowIso,
      });
    } catch (err) {
      if (rawSlug && isUniqueSlugError(err)) {
        throw new AppError("CONFLICT", 409, "entries.slugExists", {
          params: { slug: rawSlug },
        });
      }
      throw err;
    }

    const writeStmts: D1PreparedStatement[] = [];
    if (!rawSlug) {
      const idStr = String(created.id);
      writeStmts.push(
        db
          .prepare(
            "UPDATE entries SET slug = CASE WHEN EXISTS(SELECT 1 FROM entries WHERE slug = ? AND id != ?) THEN 'post-' || ? ELSE ? END WHERE id = ? RETURNING slug",
          )
          .bind(idStr, created.id, idStr, idStr, created.id),
      );
    }

    const host = c.get("pluginHost");
    requireTaskQueue(c.env);
    const compileTasks: Array<{ type: string; data: Record<string, unknown> }> = [];
    const defaultFeaturesJson = JSON.stringify({
      hasCode: false,
      hasMath: false,
      hasMermaid: false,
      hasImages: false,
    });

    for (const [sortOrder, tr] of input.translations.entries()) {
      const task = buildCompileTaskPayload(created.id, tr);
      writeStmts.push(
        prepInsert(db, "entry_translations", {
          entry_id: created.id,
          locale: tr.locale,
          title: tr.title,
          summary: tr.summary,
          ai_summary: tr.aiSummary?.trim() || null,
          content_md: tr.contentMd,
          rendered_html: task.hasOversizedHtml ? (tr.renderedHtml ?? "") : "",
          toc_json: "[]",
          features_json: defaultFeaturesJson,
          render_version: 0,
          render_mode: "edge-fallback",
          plain_text: "",
          sort_order: sortOrder,
          updated_at: nowIso,
        }),
      );
      compileTasks.push({ type: task.type, data: task.data });
    }

    if (host) {
      await host.kernel.events.serial("entry:write-batch", {
        db: db as unknown as RinD1Database,
        entryId: created.id,
        isNew: true,
        body: input as unknown as Record<string, unknown>,
        nowIso,
        statements: writeStmts,
      });
    }
    writeStmts.push(prepareCacheEpochBumpStatement(db, nowIso));

    const batchResults = await db.batch(writeStmts);
    const finalSlug = rawSlug
      ? rawSlug
      : (((batchResults[0]?.results?.[0] as { slug?: string } | undefined)?.slug ??
          String(created.id)) as string);
    const cacheEpoch = parseCacheEpochFromBatchResult(
      batchResults[batchResults.length - 1] as D1Result<{ value_json?: string }>,
    );

    if (compileTasks.length > 0) {
      await enqueueTaskBatch(c.env, compileTasks);
    }

    const refTexts: Array<string | null | undefined> = [input.coverImage];
    for (const tr of input.translations) {
      refTexts.push(tr.contentMd || tr.renderedHtml);
    }
    const refLabel = input.translations.find((t) => t.title.trim())?.title.trim() || finalSlug;
    await emit?.parallel(
      "media:sync-references" as never,
      {
        db: c.get("rawDb"),
        refKind: "entry",
        refId: created.id,
        refLabel,
        texts: refTexts,
      } as never,
    );

    if (host) {
      await host.kernel.events.parallel("entry:after-create", {
        db: db as unknown as RinD1Database,
        entryId: created.id,
        slug: finalSlug,
        type: created.type,
        status: created.status,
      });
      if (created.status === "published") {
        await host.kernel.events.parallel("entry:after-publish", {
          db: db as unknown as RinD1Database,
          env: c.env as unknown as Record<string, unknown>,
          siteOrigin: c.env.SITE_ORIGIN?.trim() || new URL(c.req.url).origin,
          entryId: created.id,
          slug: finalSlug,
          title: refLabel,
          type: created.type,
        });
      }
    }

    const deferStaticSync =
      compileTasks.length > 0 &&
      created.status === "published" &&
      Boolean(c.env.SITE_ORIGIN?.trim());
    setCacheScope(
      c,
      created.status === "published" ? resourceCacheScope("entry", created.id) : "none",
      { deferStaticSync },
    );
    return c.json({ id: created.id, slug: finalSlug, type: created.type, cacheEpoch }, 201);
  });
}
