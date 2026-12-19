import type { CommentDTO, CommentStatus } from "@openrin/blog-core/contracts";
import { parseCacheEpochFromBatchResult, prepareCacheEpochBumpStatement } from "@openrin/core";
import { prepInsert, type TableRow } from "@openrin/db";
import type { PluginRuntimeContext } from "@openrin/plugin-kernel/server";

export function resolveSiteOrigin(envOrigin: string | undefined, reqUrl: string): string {
  return envOrigin?.trim() || new URL(reqUrl).origin;
}

export async function insertCommentRow(params: {
  db: D1Database;
  rawDb: D1Database;
  emit?: PluginRuntimeContext["emit"];
  row: {
    entry_id: number;
    user_id: number | null;
    parent_id: number | null;
    guest_name: string;
    guest_email: string;
    guest_website: string;
    content: string;
    status: CommentStatus;
    created_at: string;
    updated_at: string;
  };
  bumpEpoch: boolean;
}): Promise<{ inserted: TableRow<"comments">; cacheEpoch: number }> {
  const { db, rawDb, emit, row, bumpEpoch } = params;
  const stmts: D1PreparedStatement[] = [prepInsert(db, "comments", row, { returning: true })];
  if (bumpEpoch) {
    stmts.push(prepareCacheEpochBumpStatement(db, row.updated_at));
  }
  const results = await db.batch(stmts);
  const inserted = results[0]?.results?.[0] as TableRow<"comments"> | undefined;
  if (!inserted) {
    throw new Error("Comment insert returned no row");
  }
  const cacheEpoch = bumpEpoch
    ? parseCacheEpochFromBatchResult(results[1] as D1Result<{ value_json?: string }> | undefined)
    : 0;
  await emit?.parallel(
    "media:sync-references" as never,
    {
      db: rawDb,
      refKind: "comment",
      refId: inserted.id,
      refLabel: `#${inserted.id}`,
      texts: [inserted.content],
    } as never,
  );
  return { inserted, cacheEpoch };
}

export function buildCreatedCommentDto(
  row: TableRow<"comments">,
  authorName: string,
  authorAvatar: string | null,
  isRegisteredUser: boolean,
): CommentDTO {
  return {
    id: row.id,
    entryId: row.entry_id,
    parentId: row.parent_id,
    authorName,
    authorAvatar,
    authorWebsite: row.guest_website || null,
    isRegisteredUser,
    content: row.content,
    status: row.status as CommentStatus,
    createdAt: row.created_at,
  };
}
