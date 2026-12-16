export const VISIT_DEDUPE_TTL_MS = 10 * 60 * 1000;

export interface VisitCacheEntry {
  ts: number;
  pv?: number;
  uv?: number;
}

export interface VisitStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function readVisitCache(
  storage: VisitStorage | null | undefined,
  key: string,
  now = Date.now(),
): VisitCacheEntry | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<VisitCacheEntry> | null;
    if (!parsed || typeof parsed.ts !== "number" || !Number.isFinite(parsed.ts)) return null;
    if (now - parsed.ts >= VISIT_DEDUPE_TTL_MS) return null;
    return {
      ts: parsed.ts,
      ...(typeof parsed.pv === "number" && Number.isFinite(parsed.pv) ? { pv: parsed.pv } : {}),
      ...(typeof parsed.uv === "number" && Number.isFinite(parsed.uv) ? { uv: parsed.uv } : {}),
    };
  } catch {
    return null;
  }
}

export function writeVisitCache(
  storage: VisitStorage | null | undefined,
  key: string,
  entry: VisitCacheEntry,
): void {
  if (!storage) return;
  try {
    storage.setItem(key, JSON.stringify(entry));
  } catch {
    // Ignore storage quota or privacy-mode errors.
  }
}

export interface VisibilityDocument {
  readonly visibilityState: string;
  addEventListener: (type: "visibilitychange", listener: () => void) => void;
  removeEventListener?: (type: "visibilitychange", listener: () => void) => void;
}

export function runWhenVisible(doc: VisibilityDocument, fn: () => void): void {
  if (doc.visibilityState === "visible") {
    fn();
    return;
  }
  let fired = false;
  const onChange = () => {
    if (fired || doc.visibilityState !== "visible") return;
    fired = true;
    doc.removeEventListener?.("visibilitychange", onChange);
    fn();
  };
  doc.addEventListener("visibilitychange", onChange);
}
