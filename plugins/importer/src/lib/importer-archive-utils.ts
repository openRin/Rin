import { slugify as baseSlugify } from "@openrin/server/utils";
import { extractImageUrlsFromText, type RinArchiveData, type RinArchiveFeed } from "./archive.ts";
import { resolveArchiveRelativePath } from "./archive-yaml.ts";

export const BATCH_CHUNK_SIZE = 50;
export const IN_QUERY_CHUNK_SIZE = 80;

export function parsePositiveFeedId(raw: unknown): number | null {
  if (typeof raw === "number") {
    return Number.isSafeInteger(raw) && raw > 0 ? raw : null;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (/^[1-9]\d*$/.test(trimmed)) {
      const parsed = Number(trimmed);
      return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
    }
  }
  return null;
}

export function resolveArchiveFeedSlug(feed: Pick<RinArchiveFeed, "id" | "alias" | "slug">): {
  slug: string | null;
  feedId: number | null;
} {
  const feedId = parsePositiveFeedId(feed.id);
  const cleanExplicit = (val: unknown): string | null => {
    if (typeof val !== "string") return null;
    const trimmed = val.trim();
    if (!trimmed) return null;
    const cleaned = baseSlugify(trimmed, "");
    return cleaned || null;
  };

  const explicit = cleanExplicit(feed.alias) ?? cleanExplicit(feed.slug);
  if (explicit) {
    return { slug: explicit, feedId };
  }
  if (feedId !== null) {
    return { slug: String(feedId), feedId };
  }
  return { slug: null, feedId: null };
}

export function parseBoolField(val: unknown, fallback = true): boolean {
  if (val === "false" || val === "0") return false;
  if (val === "true" || val === "1") return true;
  return fallback;
}

export function normalizeSiteUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, "").toLowerCase();
}

export function normalizeTs(raw?: string | null): string {
  if (!raw) return "";
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? raw.trim() : d.toISOString().slice(0, 19);
}

export function collectArchiveNeededTargets(
  archive: RinArchiveData,
  scopes: { includeEntries: boolean; includeMoments: boolean; includeFriends: boolean },
): { neededPaths: Set<string>; neededUrls: Set<string> } {
  const neededPaths = new Set<string>();
  const neededUrls = new Set<string>();
  const recordRef = (baseDir: string, ref: string | null | undefined) => {
    if (!ref) return;
    const trimmed = ref.trim();
    if (!trimmed) return;
    neededUrls.add(trimmed);
    const hashIdx = trimmed.indexOf("#");
    if (hashIdx > 0) neededUrls.add(trimmed.slice(0, hashIdx));
    const zipPath = resolveArchiveRelativePath(baseDir, trimmed);
    if (zipPath) neededPaths.add(zipPath);
  };

  if (scopes.includeEntries) {
    for (const f of archive.feeds) {
      const dir = f.baseDir ?? "";
      recordRef(dir, f.coverImage);
      if (f.content) {
        for (const u of extractImageUrlsFromText(f.content)) recordRef(dir, u);
      }
      for (const tr of f.translations ?? []) {
        for (const u of extractImageUrlsFromText(tr.contentMd ?? "")) recordRef(dir, u);
      }
    }
  }
  if (scopes.includeMoments) {
    for (const m of archive.moments) {
      const dir = m.baseDir ?? "";
      if (m.content) {
        for (const u of extractImageUrlsFromText(m.content)) recordRef(dir, u);
      }
      for (const u of m.mediaUrls ?? []) recordRef(dir, u);
      if (m.translations) {
        for (const tr of Object.values(m.translations)) {
          for (const u of extractImageUrlsFromText(tr.contentMd ?? "")) recordRef(dir, u);
        }
      }
    }
  }
  if (scopes.includeFriends) {
    for (const fr of archive.friends) {
      recordRef(fr.baseDir ?? "", fr.avatar);
    }
  }
  return { neededPaths, neededUrls };
}
