import type { CommentDTO, CommentMetaItem } from "./contracts/modules.ts";

export const COMMENT_META_EXTRAS_KEY = "commentMetaById" as const;
export const MAX_COMMENT_META_ITEMS = 8;

const MAX_LABEL_LEN = 64;
const MAX_TITLE_LEN = 160;
const MAX_KEY_LEN = 32;

export function sanitizeCommentMetaItems(
  items: readonly CommentMetaItem[] | undefined,
): CommentMetaItem[] {
  if (!Array.isArray(items) || items.length === 0) return [];
  const seen = new Set<string>();
  const out: CommentMetaItem[] = [];

  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const rawLabel =
      typeof item.label === "string" ? item.label.trim().slice(0, MAX_LABEL_LEN) : "";
    if (!rawLabel) continue;
    const rawKey = typeof item.key === "string" ? item.key.trim().slice(0, MAX_KEY_LEN) : undefined;
    const key = rawKey || undefined;
    const dedupeKey = `${key ?? ""}\0${rawLabel}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    const rawTitle =
      typeof item.title === "string" ? item.title.trim().slice(0, MAX_TITLE_LEN) : undefined;
    const title = rawTitle || undefined;

    out.push({
      label: rawLabel,
      ...(title ? { title } : {}),
      ...(key ? { key } : {}),
    });
    if (out.length >= MAX_COMMENT_META_ITEMS) break;
  }

  return out;
}

export function appendCommentMeta(
  comment: CommentDTO,
  items: readonly CommentMetaItem[],
): CommentDTO {
  const existing = Array.isArray(comment.meta) ? comment.meta : [];
  const merged = sanitizeCommentMetaItems([...existing, ...items]);
  if (merged.length > 0) {
    comment.meta = merged;
  } else {
    delete comment.meta;
  }
  return comment;
}

export function appendCommentMetaExtras(
  state: { extras?: Record<string, unknown> },
  commentId: number,
  items: readonly CommentMetaItem[],
): void {
  if (!Number.isInteger(commentId) || commentId < 1) return;
  const cleaned = sanitizeCommentMetaItems(items);
  if (cleaned.length === 0) return;

  if (!state.extras || typeof state.extras !== "object") {
    state.extras = {};
  }
  const extras = state.extras;
  const existingMap = extras[COMMENT_META_EXTRAS_KEY];
  let byId: Record<number, CommentMetaItem[]>;
  if (existingMap && typeof existingMap === "object" && !Array.isArray(existingMap)) {
    byId = existingMap as Record<number, CommentMetaItem[]>;
  } else {
    byId = {};
    extras[COMMENT_META_EXTRAS_KEY] = byId;
  }

  const prev =
    Object.hasOwn(byId, commentId) && Array.isArray(byId[commentId]) ? byId[commentId]! : [];
  byId[commentId] = sanitizeCommentMetaItems([...prev, ...cleaned]);
}

export function resolveCommentMetaItems(
  comment: CommentDTO,
  extras?: Record<string, unknown>,
): CommentMetaItem[] {
  const extrasMap = extras?.[COMMENT_META_EXTRAS_KEY];
  const fromExtras =
    extrasMap &&
    typeof extrasMap === "object" &&
    !Array.isArray(extrasMap) &&
    Object.hasOwn(extrasMap, comment.id) &&
    Array.isArray((extrasMap as Record<number, unknown>)[comment.id])
      ? (extrasMap as Record<number, CommentMetaItem[]>)[comment.id]!
      : [];
  const existing = Array.isArray(comment.meta) ? comment.meta : [];
  return sanitizeCommentMetaItems([...existing, ...fromExtras]);
}
