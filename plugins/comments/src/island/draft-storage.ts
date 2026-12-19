export const MAX_COMMENT_DRAFTS = 20;

export function draftStorageKey(entryId: number): string {
  return `rin-comment-drafts-${entryId}`;
}

export function legacyDraftStorageKey(entryId: number): string {
  return `rin-comment-draft-${entryId}`;
}

export function draftTargetKey(parentId: number | null): string {
  return parentId === null ? "root" : String(parentId);
}

function getStorage(override?: Storage | null): Storage | null {
  if (override !== undefined) return override;
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

function readDraftMap(entryId: number, store: Storage): Record<string, string> {
  try {
    const raw = store.getItem(draftStorageKey(entryId));
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const map: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === "string" && value.length > 0) {
        map[key] = value;
      }
    }
    return map;
  } catch {
    return {};
  }
}

function readLegacyDraftObject(
  entryId: number,
  store: Storage,
): Partial<Record<string, unknown>> | null {
  try {
    const raw = store.getItem(legacyDraftStorageKey(entryId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as Partial<Record<string, unknown>>;
  } catch {
    return null;
  }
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
    const legacy = readLegacyDraftObject(entryId, store);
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

  if (!content) {
    delete map[target];
  } else {
    delete map[target];
    map[target] = content;
    const keys = Object.keys(map);
    while (keys.length > MAX_COMMENT_DRAFTS) {
      const oldest = keys.shift();
      if (oldest) delete map[oldest];
    }
  }

  try {
    if (Object.keys(map).length === 0) {
      store.removeItem(draftStorageKey(entryId));
    } else {
      store.setItem(draftStorageKey(entryId), JSON.stringify(map));
    }
    if (target === "root") {
      store.removeItem(legacyDraftStorageKey(entryId));
    }
  } catch {
    // Ignore storage quota or private-browsing errors
  }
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
  if (!store) return null;
  const legacy = readLegacyDraftObject(entryId, store);
  if (!legacy) return null;
  const guestName = typeof legacy.guestName === "string" ? legacy.guestName : "";
  const guestEmail = typeof legacy.guestEmail === "string" ? legacy.guestEmail : "";
  const guestWebsite = typeof legacy.guestWebsite === "string" ? legacy.guestWebsite : "";
  if (!guestName && !guestEmail && !guestWebsite) return null;
  return { guestName, guestEmail, guestWebsite };
}
