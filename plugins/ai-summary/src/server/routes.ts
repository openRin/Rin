import { canManageEntry, captureEntryWrites } from "@openrin/blog-core";
import { Router } from "@openrin/contracts/router";
import type { ServerEnv } from "@openrin/server";
import { requireAuth } from "@openrin/server/auth";
import { AppError, resolveRequestLocaleFromContext } from "@openrin/server/errors";
import { enqueueTask } from "@openrin/server/task-queue";
import { parseIdParam } from "@openrin/server/utils";
import { generateAiSummaryForEntry } from "./generate.ts";

export function createAiSummaryRoutes(): Router<ServerEnv> {
  const app = new Router<ServerEnv>();

  app.post("/:id/ai-summary", requireAuth, async (c) => {
    const id = parseIdParam(c, "id", "entries.invalidId");
    const db = c.get("db");
    const user = c.get("user")!;
    const entry = await db
      .prepare("SELECT id, author_id, status, listed FROM entries WHERE id = ? LIMIT 1")
      .bind(id)
      .first<{ id: number; author_id: number; status: string; listed?: number }>();
    if (!entry) {
      throw new AppError("NOT_FOUND", 404, "entries.notFound");
    }
    if (!canManageEntry(user, entry.author_id)) {
      throw new AppError("FORBIDDEN", 403, "common.insufficientPermissions");
    }

    let locale: string | undefined;
    let override: { title?: string; contentMd?: string } | undefined;
    try {
      const body = (await c.req.json()) as {
        locale?: string;
        title?: string;
        contentMd?: string;
      };
      if (typeof body?.locale === "string" && body.locale.trim()) {
        locale = body.locale.trim();
      }
      if (typeof body?.title === "string" || typeof body?.contentMd === "string") {
        override = {
          title: typeof body.title === "string" ? body.title : undefined,
          contentMd: typeof body.contentMd === "string" ? body.contentMd : undefined,
        };
      }
    } catch {
      // Optional body
    }

    if (!override) {
      await enqueueTask(c.env, { type: "ai-summary", data: { entryId: id, locale } });
      return c.json({ ok: true, queued: true });
    }

    const isPublished = entry.status === "published";
    const isListed = isPublished && Boolean(entry.listed);
    const finishWrites = captureEntryWrites(c.get("writeProvenance"));
    let res: Awaited<ReturnType<typeof generateAiSummaryForEntry>>;
    try {
      res = await generateAiSummaryForEntry(
        db as unknown as D1Database,
        id,
        locale,
        override,
        resolveRequestLocaleFromContext(c),
        c.env,
      );
      finishWrites([id], res.ok && isPublished ? [id] : [], res.ok && isListed ? [id] : []);
    } catch (err) {
      finishWrites([id], [], []);
      throw err;
    }

    return c.json({
      ok: res.ok,
      queued: false,
      aiSummary: res.aiSummary,
      reason: res.reason,
    });
  });

  return app;
}
