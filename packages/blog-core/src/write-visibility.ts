/** Refine only the tags emitted by a handler's own write batch. */
export function captureWrites(tracker?: {
  mutatedTags: Set<string>;
  structuralTables: Set<string>;
}) {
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
