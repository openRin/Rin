function slugifyTag(raw: string): string {
  const clean = raw
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}-]+/gu, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return clean || "tag";
}

export function prepareSyncTagsStatements(
  db: D1Database,
  entryId: number,
  rawTagSlugs: readonly string[],
  options: { replace?: boolean; nowIso?: string } = {},
): D1PreparedStatement[] {
  const stmts: D1PreparedStatement[] = [];
  if (options.replace !== false) {
    stmts.push(db.prepare("DELETE FROM entry_tags WHERE entry_id = ?").bind(entryId));
  }

  const bySlug = new Map<string, string>();
  for (const raw of rawTagSlugs) {
    const name = raw.trim();
    if (!name) continue;
    const tagSlug = slugifyTag(name);
    if (!bySlug.has(tagSlug)) {
      bySlug.set(tagSlug, name);
    }
  }

  if (bySlug.size === 0) {
    return stmts;
  }

  const nowIso = options.nowIso ?? new Date().toISOString();
  for (const [tagSlug, name] of bySlug.entries()) {
    stmts.push(
      db
        .prepare(
          "INSERT INTO tags (slug, name, created_at) VALUES (?, ?, ?) ON CONFLICT(slug) DO NOTHING",
        )
        .bind(tagSlug, name, nowIso),
    );
    stmts.push(
      db
        .prepare(
          "INSERT OR IGNORE INTO entry_tags (entry_id, tag_id, created_at) SELECT ?, id, ? FROM tags WHERE slug = ?",
        )
        .bind(entryId, nowIso, tagSlug),
    );
  }
  return stmts;
}

export async function syncTagsForEntry(
  db: D1Database,
  entryId: number,
  rawTagSlugs: readonly string[],
  options: { replace?: boolean } = {},
): Promise<void> {
  const stmts = prepareSyncTagsStatements(db, entryId, rawTagSlugs, options);
  if (stmts.length === 0) return;
  await db.batch(stmts);
}
