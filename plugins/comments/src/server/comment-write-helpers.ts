import type { CommentDTO, CommentStatus } from "@openrin/blog-core/contracts";
import { parseCacheEpochFromBatchResult, prepareCacheEpochBumpStatement } from "@openrin/core";
import { prepInsert, type TableRow } from "@openrin/db";
import type { PluginRuntimeContext } from "@openrin/plugin-kernel/server";
import { AppError, type ServerErrorKey } from "@openrin/server/errors";

export const resolveSiteOrigin = (envOrigin: string | undefined, reqUrl: string): string =>
  envOrigin?.trim() || new URL(reqUrl).origin;

export const inPlaceholders = (len: number): string => Array(len).fill("?").join(", ");

export function parseIsoDateOrThrow(raw: string, errorKey: ServerErrorKey): string {
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) throw new AppError("VALIDATION_ERROR", 400, errorKey);
  return parsed.toISOString();
}

export function pickEntryTitle(
  translations: readonly { locale: string; title: string }[],
  defaultLocale: string,
  fallbackSlug: string,
): string {
  return (
    translations.find((tr) => tr.locale === defaultLocale && tr.title.trim())?.title.trim() ||
    translations.find((tr) => tr.title.trim())?.title.trim() ||
    fallbackSlug
  );
}

const MEDIA_REF_CANDIDATE_RE = /\/blob\/|https?:\/\/|uploads\/|src=/i;

export const hasMediaRefCandidate = (text: string | null | undefined): boolean =>
  Boolean(text && MEDIA_REF_CANDIDATE_RE.test(text));

export function syncCommentMediaRefs(
  emit: PluginRuntimeContext["emit"] | undefined,
  db: D1Database,
  refId: number,
  texts: readonly string[],
  refLabel = `#${refId}`,
): Promise<unknown> | undefined {
  return emit?.parallel(
    "media:sync-references" as never,
    { db, refKind: "comment", refId, refLabel, texts } as never,
  );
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
  if (bumpEpoch) stmts.push(prepareCacheEpochBumpStatement(db, row.updated_at));
  const results = await db.batch(stmts);
  const inserted = results[0]?.results?.[0] as TableRow<"comments"> | undefined;
  if (!inserted) throw new Error("Comment insert returned no row");
  const cacheEpoch = bumpEpoch
    ? parseCacheEpochFromBatchResult(results[1] as D1Result<{ value_json?: string }> | undefined)
    : 0;
  if (hasMediaRefCandidate(inserted.content)) {
    await syncCommentMediaRefs(emit, rawDb, inserted.id, [inserted.content]);
  }
  return { inserted, cacheEpoch };
}

export function buildCreatedCommentDto(
  row: Pick<
    TableRow<"comments">,
    "id" | "entry_id" | "parent_id" | "guest_website" | "content" | "status" | "created_at"
  >,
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
