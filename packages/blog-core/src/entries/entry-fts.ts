export interface FtsTranslationInput {
  id?: number;
  locale: string;
  title: string;
  summary: string;
  plainText: string;
}

export function prepareDeleteEntryFtsStatement(
  d1: D1Database,
  entryId: number,
): D1PreparedStatement {
  return d1.prepare("DELETE FROM entries_fts WHERE entry_id = ?").bind(entryId);
}

export function prepareSyncEntryFtsStatements(
  d1: D1Database,
  entryId: number,
  status: string,
  translations: readonly FtsTranslationInput[],
  options: { skipDelete?: boolean } = {},
): D1PreparedStatement[] {
  const stmts: D1PreparedStatement[] = [];
  if (!options.skipDelete) {
    stmts.push(prepareDeleteEntryFtsStatement(d1, entryId));
  }
  if (status === "published") {
    for (const tr of translations) {
      if (typeof tr.id === "number" && Number.isInteger(tr.id) && tr.id > 0) {
        stmts.push(
          d1
            .prepare(
              "INSERT OR REPLACE INTO entries_fts (rowid, entry_id, locale, title, summary, plain_text) VALUES (?, ?, ?, ?, ?, ?)",
            )
            .bind(tr.id, entryId, tr.locale, tr.title, tr.summary, tr.plainText),
        );
      } else {
        stmts.push(
          d1
            .prepare(
              "INSERT INTO entries_fts (entry_id, locale, title, summary, plain_text) VALUES (?, ?, ?, ?, ?)",
            )
            .bind(entryId, tr.locale, tr.title, tr.summary, tr.plainText),
        );
      }
    }
  }
  return stmts;
}

export function prepareUpdateEntryFtsPlainTextStatement(
  d1: D1Database,
  translationId: number,
  plainText: string,
): D1PreparedStatement {
  return d1
    .prepare("UPDATE entries_fts SET plain_text = ? WHERE rowid = ?")
    .bind(plainText, translationId);
}

export function prepareSyncEntryFtsFromDbStatement(
  d1: D1Database,
  entryId: number,
): D1PreparedStatement {
  return d1
    .prepare(
      "INSERT OR REPLACE INTO entries_fts (rowid, entry_id, locale, title, summary, plain_text) " +
        "SELECT id, entry_id, locale, title, summary, plain_text FROM entry_translations WHERE entry_id = ?",
    )
    .bind(entryId);
}

export async function syncEntryFts(
  d1: D1Database,
  entryId: number,
  status: string,
  translations: readonly FtsTranslationInput[],
  options: { skipDelete?: boolean } = {},
): Promise<void> {
  const stmts = prepareSyncEntryFtsStatements(d1, entryId, status, translations, options);
  if (stmts.length === 0) return;
  await d1.batch(stmts);
}

export async function deleteEntryFts(d1: D1Database, entryId: number): Promise<void> {
  await prepareDeleteEntryFtsStatement(d1, entryId).run();
}
