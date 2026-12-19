import type { CommentDTO } from "@openrin/blog-core/contracts";
import { getStorage, readStorageJson, writeStorageJson } from "./storage-util.ts";

export const PENDING_COMMENT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface PendingCommentRecord {
  comment: CommentDTO;
  replyToName?: string;
  savedAt: number;
}

export const pendingCommentsStorageKey = (entryId: number): string =>
  `rin-pending-comments-${entryId}`;

function isValidRecord(val: unknown): val is PendingCommentRecord {
  if (!val || typeof val !== "object") return false;
  const rec = val as Partial<PendingCommentRecord>;
  return (
    typeof rec.savedAt === "number" &&
    Number.isFinite(rec.savedAt) &&
    typeof rec.comment?.id === "number" &&
    typeof rec.comment?.content === "string"
  );
}

function writePendingComments(
  entryId: number,
  records: PendingCommentRecord[],
  storage?: Storage | null,
): void {
  const store = getStorage(storage);
  if (!store) return;
  writeStorageJson(store, pendingCommentsStorageKey(entryId), records.length > 0 ? records : null);
}

export function loadPendingComments(
  entryId: number,
  now = Date.now(),
  storage?: Storage | null,
): PendingCommentRecord[] {
  const store = getStorage(storage);
  if (!store) return [];
  const key = pendingCommentsStorageKey(entryId);
  const parsed = readStorageJson(store, key);
  if (parsed === null) return [];
  if (!Array.isArray(parsed)) {
    writeStorageJson(store, key, null);
    return [];
  }
  const valid = parsed.filter(
    (item): item is PendingCommentRecord =>
      isValidRecord(item) && now - item.savedAt >= 0 && now - item.savedAt < PENDING_COMMENT_TTL_MS,
  );
  if (valid.length !== parsed.length) writePendingComments(entryId, valid, store);
  return valid;
}

export function savePendingComment(
  entryId: number,
  comment: CommentDTO,
  replyToName?: string,
  now = Date.now(),
  storage?: Storage | null,
): PendingCommentRecord[] {
  const existing = loadPendingComments(entryId, now, storage).filter(
    (item) => item.comment.id !== comment.id,
  );
  const next: PendingCommentRecord[] = [
    ...existing,
    { comment, ...(replyToName ? { replyToName } : {}), savedAt: now },
  ];
  writePendingComments(entryId, next, storage);
  return next;
}

export function pruneApprovedPendingComments(
  entryId: number,
  isApprovedInDom: (commentId: number) => boolean,
  now = Date.now(),
  storage?: Storage | null,
): PendingCommentRecord[] {
  const existing = loadPendingComments(entryId, now, storage);
  if (existing.length === 0) return [];
  const remaining = existing.filter((item) => !isApprovedInDom(item.comment.id));
  if (remaining.length !== existing.length) writePendingComments(entryId, remaining, storage);
  return remaining;
}
