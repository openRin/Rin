import { sanitizeCommentMetaItems } from "@openrin/blog-core";
import type { CommentDTO } from "@openrin/blog-core/contracts";
import type { RinD1Database } from "@openrin/contracts";
import { batchStatements } from "@openrin/db";
import type { ServerEnv } from "@openrin/server";

type CommentHydrateApplier = (
  results: ReadonlyArray<{ results?: unknown[] }>,
  offset: number,
  comments: Array<Record<string, unknown>>,
) => number;

export async function hydrateCommentDtos(
  host: ServerEnv["Variables"]["pluginHost"],
  db: D1Database,
  options: {
    scope: "public" | "admin";
    entryId?: number;
    items: CommentDTO[];
  },
): Promise<void> {
  const { scope, entryId, items } = options;
  if (!host || items.length === 0) return;

  const statements: D1PreparedStatement[] = [];
  const applyResults: CommentHydrateApplier[] = [];
  await host.kernel.events.serial("comments:hydrate-batch-plan", {
    db: db as unknown as RinD1Database,
    scope,
    ...(entryId !== undefined ? { entryId } : {}),
    commentIds: items.map((item) => item.id),
    statements,
    applyResults,
  });

  if (applyResults.length === 0) return;
  const results = statements.length > 0 ? await batchStatements(db, statements, 50) : [];
  let offset = 0;
  for (const apply of applyResults) {
    const consumed = apply(results, offset, items as unknown as Array<Record<string, unknown>>);
    offset += Math.max(0, Number(consumed) || 0);
  }

  for (const item of items) {
    if (item.meta !== undefined) {
      const cleaned = sanitizeCommentMetaItems(item.meta);
      if (cleaned.length > 0) {
        item.meta = cleaned;
      } else {
        delete item.meta;
      }
    }
  }
}
