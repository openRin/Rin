import { isMissingTableError } from "@openrin/blog-core/fast-reader";

export const MOMENTS_MIRROR_KEY_RE =
  /^(?:[a-z]{2}(?:-[a-z]{2})?\/)?moments(?:\/page\/\d+)?\/index\.html$/i;

export async function loadCategorySlugs(db: D1Database): Promise<string[]> {
  try {
    const res = await db
      .prepare("SELECT slug FROM categories ORDER BY sort_order ASC, id ASC")
      .all<{ slug: string }>();
    return (res.results ?? []).map((r) => r.slug).filter(Boolean);
  } catch (err) {
    if (isMissingTableError(err)) return [];
    throw err;
  }
}

export async function loadMomentsCount(db: D1Database): Promise<number> {
  try {
    const row = await db.prepare("SELECT COUNT(*) AS cnt FROM moments").first<{ cnt?: number }>();
    return Number(row?.cnt ?? 0);
  } catch (err) {
    if (isMissingTableError(err)) return 0;
    throw err;
  }
}
