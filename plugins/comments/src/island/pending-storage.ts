import type { CommentDTO } from "@openrin/blog-core/contracts";

export const PENDING_COMMENT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface PendingCommentRecord {
  comment: CommentDTO;
  replyToName?: string;
  savedAt: number;
}

export function pendingCommentsStorageKey(entryId: number): string {
  return `rin-pending-comments-${entryId}`;
}

function getStorage(override?: Storage | null): Storage | null {
  if (override !== undefined) return override;
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

function isValidRecord(val: unknown): val is PendingCommentRecord {
  if (!val || typeof val !== "object") return false;
  const rec = val as Partial<PendingCommentRecord>;
  return (
    typeof rec.savedAt === "number" &&
    Number.isFinite(rec.savedAt) &&
    Boolean(rec.comment) &&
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
  const key = pendingCommentsStorageKey(entryId);
  try {
    if (records.length === 0) {
      store.removeItem(key);
    } else {
      store.setItem(key, JSON.stringify(records));
    }
  } catch {
    // Ignore storage quota or private-browsing errors
  }
}

export function loadPendingComments(
  entryId: number,
  now = Date.now(),
  storage?: Storage | null,
): PendingCommentRecord[] {
  const store = getStorage(storage);
  if (!store) return [];
  const key = pendingCommentsStorageKey(entryId);
  try {
    const raw = store.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) {
      store.removeItem(key);
      return [];
    }
    const valid = parsed.filter(
      (item): item is PendingCommentRecord =>
        isValidRecord(item) &&
        now - item.savedAt >= 0 &&
        now - item.savedAt < PENDING_COMMENT_TTL_MS,
    );
    if (valid.length !== parsed.length) {
      writePendingComments(entryId, valid, store);
    }
    return valid;
  } catch {
    return [];
  }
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
    {
      comment,
      ...(replyToName ? { replyToName } : {}),
      savedAt: now,
    },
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
  if (remaining.length !== existing.length) {
    writePendingComments(entryId, remaining, storage);
  }
  return remaining;
}
