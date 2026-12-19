import { getStorage, readStorageJson, writeStorageJson } from "./storage-util.ts";

export const MAX_COMMENT_DRAFTS = 20;

export const draftStorageKey = (entryId: number): string => `rin-comment-drafts-${entryId}`;
export const legacyDraftStorageKey = (entryId: number): string => `rin-comment-draft-${entryId}`;
export const draftTargetKey = (parentId: number | null): string =>
  parentId === null ? "root" : String(parentId);

function readObject(store: Storage, key: string): Record<string, unknown> | null {
  const parsed = readStorageJson(store, key);
  return parsed && typeof parsed === "object" && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : null;
}

function readDraftMap(entryId: number, store: Storage): Record<string, string> {
  const obj = readObject(store, draftStorageKey(entryId));
  if (!obj) return {};
  const map: Record<string, string> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (typeof value === "string" && value.length > 0) map[key] = value;
  }
  return map;
}

export function loadCommentDraft(
  entryId: number,
  parentId: number | null,
  storage?: Storage | null,
): string {
  const store = getStorage(storage);
  if (!store) return "";
  const target = draftTargetKey(parentId);
  const map = readDraftMap(entryId, store);
  if (target in map) return map[target] ?? "";
  if (target === "root") {
    const legacy = readObject(store, legacyDraftStorageKey(entryId));
    if (legacy && typeof legacy.content === "string") return legacy.content;
  }
  return "";
}

export function saveCommentDraft(
  entryId: number,
  parentId: number | null,
  content: string,
  storage?: Storage | null,
): void {
  const store = getStorage(storage);
  if (!store) return;
  const target = draftTargetKey(parentId);
  const map = readDraftMap(entryId, store);
  delete map[target];
  if (content) {
    map[target] = content;
    const keys = Object.keys(map);
    while (keys.length > MAX_COMMENT_DRAFTS) {
      const oldest = keys.shift();
      if (oldest) delete map[oldest];
    }
  }
  writeStorageJson(store, draftStorageKey(entryId), Object.keys(map).length > 0 ? map : null);
  if (target === "root") writeStorageJson(store, legacyDraftStorageKey(entryId), null);
}

export function clearCommentDraft(
  entryId: number,
  parentId: number | null,
  storage?: Storage | null,
): void {
  saveCommentDraft(entryId, parentId, "", storage);
}

export function readLegacyGuestProfile(
  entryId: number,
  storage?: Storage | null,
): { guestName: string; guestEmail: string; guestWebsite: string } | null {
  const store = getStorage(storage);
  const legacy = store ? readObject(store, legacyDraftStorageKey(entryId)) : null;
  if (!legacy) return null;
  const guestName = typeof legacy.guestName === "string" ? legacy.guestName : "";
  const guestEmail = typeof legacy.guestEmail === "string" ? legacy.guestEmail : "";
  const guestWebsite = typeof legacy.guestWebsite === "string" ? legacy.guestWebsite : "";
  return guestName || guestEmail || guestWebsite ? { guestName, guestEmail, guestWebsite } : null;
}
