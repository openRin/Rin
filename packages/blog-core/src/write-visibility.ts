export interface WriteProvenanceLike {
  mutatedTags: Set<string>;
  structuralTables: Set<string>;
}

/** Refine only the tags emitted by a handler's own write batch. */
export function captureWrites(tracker?: WriteProvenanceLike) {
  const tags = new Set(tracker?.mutatedTags);
  const tables = new Set(tracker?.structuralTables);
  return (remove: (tag: string) => boolean, structural: readonly string[] = []) => {
    if (!tracker) return;
    for (const tag of tracker.mutatedTags) {
      if (!tags.has(tag) && remove(tag)) tracker.mutatedTags.delete(tag);
    }
    for (const table of structural) {
      if (!tables.has(table)) tracker.structuralTables.delete(table);
    }
  };
}

/**
 * Contains entry/translation/tag write provenance so mutations to drafts, archived,
 * or unlisted entries never invalidate unrelated public list/entity caches.
 */
export function captureEntryWrites(tracker?: WriteProvenanceLike) {
  const refine = captureWrites(tracker);
  return (affected: number[], visible: number[], listed: number[] = visible) => {
    const hidden = new Set(affected.map((id) => `entry:${id}`));
    for (const id of visible) {
      hidden.delete(`entry:${id}`);
      tracker?.mutatedTags.add(`entry:${id}`);
    }
    const hasVisible = visible.length > 0;
    const hasListed = listed.length > 0;
    const listTables = ["entry_translations", "entry_tags", "tags"];
    const allTables = ["entries", ...listTables];
    const lists = new Set([
      "entries:list",
      "tags:list",
      "entry_tags:list",
      ...allTables.map((t) => `table:${t}`),
    ]);
    refine(
      (tag) => hidden.has(tag) || (!hasListed && lists.has(tag)),
      !hasVisible ? allTables : !hasListed ? listTables : [],
    );
  };
}
