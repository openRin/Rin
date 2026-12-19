import type { MediaReferenceKind } from "@openrin/contracts";
import { batchStatements } from "@openrin/db";

const MEDIA_EXT_PATTERN =
  "png|jpe?g|gif|webp|avif|svg|ico|bmp|tiff?|mp4|webm|mp3|ogg|wav|pdf|octetstream";
const BLOB_REF_RE = /\/blob\/([^\s"'<>()[\]\\`?#]+)/gi;
const URL_MEDIA_REF_RE = new RegExp(
  `https?:\\/\\/[^\\s"'<>()\\[\\]\\\\\`?#]+\\.(?:${MEDIA_EXT_PATTERN})(?:\\?[^\\s"'<>()\\[\\]\\\\\`#]*)?`,
  "gi",
);
const UPLOADS_KEY_REF_RE = /(?:^|[\s"'(=])((?:[a-z0-9_-]+\/)*uploads\/[^\s"'<>()[\]\\`?#]+)/gi;
const HTML_IMG_SRC_RE = /<img\b[^>]*\bsrc=["']([^"']+)["']/gi;

export function compactExcerpt(raw: string, maxLen = 28): string {
  const clean = raw
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/[#>*`[\]()_~]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return "";
  return clean.length > maxLen ? `${clean.slice(0, maxLen)}…` : clean;
}

export function extractReferencedMediaKeys(texts: Iterable<string | null | undefined>): string[] {
  const keys = new Set<string>();
  const addDecodedPath = (rawPath: string) => {
    const clean = rawPath.replace(/^\/+/, "");
    if (!clean) return;
    keys.add(clean);
    try {
      const decoded = decodeURIComponent(clean);
      if (decoded) keys.add(decoded);
    } catch {
      // Keep raw path when percent-encoding is malformed
    }
  };

  for (const raw of texts) {
    if (!raw) continue;

    const trimmed = raw.trim();
    if (
      (trimmed.startsWith("http://") ||
        trimmed.startsWith("https://") ||
        trimmed.startsWith("/blob/")) &&
      !/[\s"'<>()[\]\\`]/.test(trimmed)
    ) {
      keys.add(trimmed);
      const hIdx = trimmed.indexOf("#");
      const withoutHash = hIdx >= 0 ? trimmed.slice(0, hIdx) : trimmed;
      if (withoutHash) keys.add(withoutHash);
      const qIdx = withoutHash.indexOf("?");
      const withoutQuery = qIdx >= 0 ? withoutHash.slice(0, qIdx) : withoutHash;
      if (withoutQuery) keys.add(withoutQuery);
      if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
        try {
          const parsed = new URL(trimmed);
          addDecodedPath(parsed.pathname);
        } catch {
          // Ignore unparseable URL
        }
      } else if (withoutQuery.startsWith("/blob/")) {
        addDecodedPath(withoutQuery.slice("/blob/".length));
      }
    }

    BLOB_REF_RE.lastIndex = 0;
    let m: RegExpExecArray | null = BLOB_REF_RE.exec(raw);
    while (m !== null) {
      if (m[1]) {
        keys.add(`/blob/${m[1]}`);
        addDecodedPath(m[1]);
      }
      m = BLOB_REF_RE.exec(raw);
    }

    URL_MEDIA_REF_RE.lastIndex = 0;
    m = URL_MEDIA_REF_RE.exec(raw);
    while (m !== null) {
      const fullUrl = m[0];
      keys.add(fullUrl);
      const qIdx = fullUrl.indexOf("?");
      if (qIdx >= 0) {
        keys.add(fullUrl.slice(0, qIdx));
      }
      try {
        const parsed = new URL(fullUrl);
        addDecodedPath(parsed.pathname);
      } catch {
        // Ignore unparseable URL
      }
      m = URL_MEDIA_REF_RE.exec(raw);
    }

    UPLOADS_KEY_REF_RE.lastIndex = 0;
    m = UPLOADS_KEY_REF_RE.exec(raw);
    while (m !== null) {
      if (m[1]) {
        keys.add(m[1]);
        keys.add(`/blob/${m[1]}`);
      }
      m = UPLOADS_KEY_REF_RE.exec(raw);
    }

    if (raw.includes("src=")) {
      HTML_IMG_SRC_RE.lastIndex = 0;
      m = HTML_IMG_SRC_RE.exec(raw);
      while (m !== null) {
        const src = m[1]?.trim();
        if (src) {
          keys.add(src);
          const qIdx = src.indexOf("?");
          if (qIdx >= 0) keys.add(src.slice(0, qIdx));
        }
        m = HTML_IMG_SRC_RE.exec(raw);
      }
    }
  }
  return [...keys];
}

const MULTI_ROW_INSERT_CHUNK = 20;

export function buildMultiRowMediaRefInsertStatements(
  rawDb: D1Database,
  rows: ReadonlyArray<{ key: string; kind: MediaReferenceKind; id: number; label: string }>,
): D1PreparedStatement[] {
  const stmts: D1PreparedStatement[] = [];
  for (let i = 0; i < rows.length; i += MULTI_ROW_INSERT_CHUNK) {
    const chunk = rows.slice(i, i + MULTI_ROW_INSERT_CHUNK);
    const valuesSql = chunk.map(() => "(?, ?, ?, ?)").join(", ");
    const params: (string | number)[] = [];
    for (const r of chunk) {
      params.push(r.key, r.kind, r.id, r.label);
    }
    stmts.push(
      rawDb
        .prepare(
          `INSERT OR IGNORE INTO media_references (media_key, ref_kind, ref_id, ref_label) VALUES ${valuesSql}`,
        )
        .bind(...params),
    );
  }
  return stmts;
}

export function prepareMediaRefSyncStatements(
  rawDb: D1Database,
  refKind: MediaReferenceKind,
  refId: number,
  refLabel: string,
  texts: Iterable<string | null | undefined>,
  options?: { skipDelete?: boolean; entrySlug?: string },
): D1PreparedStatement[] {
  const stmts: D1PreparedStatement[] = [];
  if (!options?.skipDelete) {
    stmts.push(
      rawDb
        .prepare("DELETE FROM media_references WHERE ref_kind = ? AND ref_id = ?")
        .bind(refKind, refId),
    );
  }
  const keys = extractReferencedMediaKeys(texts);
  if (keys.length === 0) return stmts;
  if (refKind === "entry" && options?.entrySlug) {
    for (let i = 0; i < keys.length; i += MULTI_ROW_INSERT_CHUNK) {
      const chunk = keys.slice(i, i + MULTI_ROW_INSERT_CHUNK);
      if (chunk.length === 1) {
        stmts.push(
          rawDb
            .prepare(
              "INSERT OR IGNORE INTO media_references (media_key, ref_kind, ref_id, ref_label) SELECT ?, 'entry', id, ? FROM entries WHERE slug = ? LIMIT 1",
            )
            .bind(chunk[0]!, refLabel, options.entrySlug),
        );
      } else {
        const unionSql = chunk.map(() => "SELECT ? AS media_key").join(" UNION ALL ");
        stmts.push(
          rawDb
            .prepare(
              `INSERT OR IGNORE INTO media_references (media_key, ref_kind, ref_id, ref_label) SELECT v.media_key, 'entry', e.id, ? FROM (SELECT id FROM entries WHERE slug = ? LIMIT 1) e CROSS JOIN (${unionSql}) AS v`,
            )
            .bind(refLabel, options.entrySlug, ...chunk),
        );
      }
    }
    return stmts;
  }
  stmts.push(
    ...buildMultiRowMediaRefInsertStatements(
      rawDb,
      keys.map((key) => ({ key, kind: refKind, id: refId, label: refLabel })),
    ),
  );
  return stmts;
}

export async function syncMediaReferencesSafe(
  rawDb: D1Database,
  refKind: MediaReferenceKind,
  refId: number,
  refLabel: string,
  texts: Iterable<string | null | undefined>,
): Promise<void> {
  try {
    const stmts = prepareMediaRefSyncStatements(rawDb, refKind, refId, refLabel, texts);
    if (stmts.length > 0) await batchStatements(rawDb, stmts, 50);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!msg.includes("no such table: media_references")) {
      throw err;
    }
  }
}
