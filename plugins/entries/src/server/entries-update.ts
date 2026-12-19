import { canManageEntry } from "@openrin/blog-core";
import { UpsertEntrySchema } from "@openrin/blog-core/contracts";
import type { InferOutput, RinD1Database } from "@openrin/contracts";
import type { Router } from "@openrin/contracts/router";
import { parseCacheEpochFromBatchResult, prepareCacheEpochBumpStatement } from "@openrin/core";
import { prepDelete, prepInsert, prepUpdate } from "@openrin/db";
import { RENDER_VERSION } from "@openrin/markdown/text";
import type { PluginRuntimeContext } from "@openrin/plugin-kernel/server";
import type { ServerEnv } from "@openrin/server";
import { resourceCacheScope, setCacheScope } from "@openrin/server/cache-scope";
import { AppError, validateJson } from "@openrin/server/errors";
import { enqueueTaskBatch, requireTaskQueue } from "@openrin/server/task-queue";
import { parseIdParam } from "@openrin/server/utils";
import { buildCompileTaskPayload, isUniqueSlugError } from "./entries-create.ts";
import { hashEntryPassword } from "./entry-password.ts";

export function registerEntryUpdateRoute(
  app: Router<ServerEnv>,
  emit?: PluginRuntimeContext["emit"],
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
          "SELECT locale, title, summary, content_md, rendered_html, toc_json, features_json, render_version, render_mode, plain_text, ai_summary FROM entry_translations WHERE entry_id = ?",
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
    const existing = (preResults[0]?.results?.[0] ?? null) as {
      id: number;
      slug: string;
      type: string;
      author_id: number;
      published_at: string | null;
      status: string;
      password_hash?: string | null;
    } | null;
    if (!existing) {
      throw new AppError("NOT_FOUND", 404, "entries.notFound");
    }
    if (!canManageEntry(user, existing.author_id)) {
      throw new AppError("FORBIDDEN", 403, "entries.notOwner");
    }

    const idTaken = Boolean(preResults[2]?.results?.[0]);
    const nextSlug = rawSlug
      ? rawSlug
      : existing.slug === idSlug
        ? idSlug
        : idTaken
          ? `post-${id}`
          : idSlug;

    const prevTranslations = (preResults[1]?.results ?? []) as Array<{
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
    }>;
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

    const writeStmts: D1PreparedStatement[] = [
      prepUpdate(
        db,
        "entries",
        {
          slug: nextSlug,
          type: input.type,
          status: input.status,
          cover_image: input.coverImage ?? null,
          pinned: input.pinned ? 1 : 0,
          listed: input.listed ? 1 : 0,
          ...passwordUpdates,
          published_at: publishedAt,
          updated_at: nowIso,
        },
        { id },
      ),
      prepDelete(db, "entry_translations", { entry_id: id }),
    ];

    const host = c.get("pluginHost");
    const compileTasks: Array<{ type: string; data: Record<string, unknown> }> = [];
    const defaultFeaturesJson = JSON.stringify({
      hasCode: false,
      hasMath: false,
      hasMermaid: false,
      hasImages: false,
    });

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

      if (isUnchanged && prev) {
        writeStmts.push(
          prepInsert(db, "entry_translations", {
            entry_id: id,
            locale: tr.locale,
            title: tr.title,
            summary: tr.summary,
            ai_summary: aiSummary,
            content_md: tr.contentMd,
            rendered_html: prev.rendered_html,
            toc_json: prev.toc_json,
            features_json: prev.features_json,
            render_version: prev.render_version,
            render_mode: prev.render_mode,
            plain_text: prev.plain_text,
            sort_order: sortOrder,
            updated_at: nowIso,
          }),
        );
      } else {
        requireTaskQueue(c.env);
        const task = buildCompileTaskPayload(id, tr);
        writeStmts.push(
          prepInsert(db, "entry_translations", {
            entry_id: id,
            locale: tr.locale,
            title: tr.title,
            summary: tr.summary,
            ai_summary: aiSummary,
            content_md: tr.contentMd,
            rendered_html: task.hasOversizedHtml
              ? (tr.renderedHtml ?? "")
              : (prev?.rendered_html ?? ""),
            toc_json: prev?.toc_json ?? "[]",
            features_json: prev?.features_json ?? defaultFeaturesJson,
            render_version: 0,
            render_mode: prev?.render_mode ?? "edge-fallback",
            plain_text: prev?.plain_text ?? "",
            sort_order: sortOrder,
            updated_at: nowIso,
          }),
        );
        compileTasks.push({ type: task.type, data: task.data });
      }
    }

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
    writeStmts.push(prepareCacheEpochBumpStatement(db, nowIso));

    let batchResults: D1Result[];
    try {
      batchResults = await db.batch(writeStmts);
    } catch (err) {
      if (isUniqueSlugError(err)) {
        throw new AppError("CONFLICT", 409, "entries.slugExists", {
          params: { slug: nextSlug },
        });
      }
      throw err;
    }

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
    const refLabel = input.translations.find((t) => t.title.trim())?.title.trim() || nextSlug;
    await emit?.parallel(
      "media:sync-references" as never,
      {
        db: c.get("rawDb"),
        refKind: "entry",
        refId: id,
        refLabel,
        texts: refTexts,
      } as never,
    );

    if (host) {
      await host.kernel.events.parallel("entry:after-update", {
        db: db as unknown as RinD1Database,
        entryId: id,
        slug: nextSlug,
        type: input.type,
        status: input.status,
      });
      if (input.status === "published" && existing.status !== "published") {
        await host.kernel.events.parallel("entry:after-publish", {
          db: db as unknown as RinD1Database,
          env: c.env as unknown as Record<string, unknown>,
          siteOrigin: c.env.SITE_ORIGIN?.trim() || new URL(c.req.url).origin,
          entryId: id,
          slug: nextSlug,
          title: refLabel,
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
      cacheEpoch,
    });
  });
}
