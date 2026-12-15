export interface FtsTranslationInput {
  locale: string;
  title: string;
  summary: string;
  plainText: string;
}

export async function syncEntryFts(
  d1: D1Database,
  entryId: number,
  status: string,
  translations: readonly FtsTranslationInput[],
): Promise<void> {
  await d1.prepare("DELETE FROM entries_fts WHERE entry_id = ?").bind(entryId).run();

  if (status !== "published") {
    return;
  }

  for (const tr of translations) {
    await d1
      .prepare(
        "INSERT INTO entries_fts (entry_id, locale, title, summary, plain_text) VALUES (?, ?, ?, ?, ?)",
      )
      .bind(entryId, tr.locale, tr.title, tr.summary, tr.plainText)
      .run();
  }
}

export async function deleteEntryFts(d1: D1Database, entryId: number): Promise<void> {
  await d1.prepare("DELETE FROM entries_fts WHERE entry_id = ?").bind(entryId).run();
}
