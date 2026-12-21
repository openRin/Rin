import type {
  MediaCollectLiveRefsPayload,
  MediaRewriteUrlsPayload,
} from "@openrin/blog-core/events";
import { isMissingTableError } from "@openrin/core";

export function registerFriendsMediaHooks(payload: MediaCollectLiveRefsPayload): void {
  const db = payload.db as unknown as D1Database;
  payload.liveContributors.push({
    id: "friends",
    table: "friends",
    statements: [db.prepare("SELECT id, name, avatar_url FROM friends WHERE avatar_url != ''")],
    parse(results, offset) {
      const refs: Array<{ mediaKey: string; kind: "friend"; id: number; label: string }> = [];
      for (const f of (results[offset]?.results ?? []) as Array<{
        id: number;
        name: string;
        avatar_url: string;
      }>) {
        if (!f.avatar_url) continue;
        const keys = extractFriendAvatarKeys(f.avatar_url);
        for (const mediaKey of keys) {
          refs.push({ mediaKey, kind: "friend", id: f.id, label: f.name });
        }
      }
      return refs;
    },
  });
}

function extractFriendAvatarKeys(rawUrl: string): string[] {
  const trimmed = rawUrl.trim();
  if (!trimmed) return [];
  const keys = new Set<string>();
  const addDecodedPath = (rawPath: string) => {
    const clean = rawPath.replace(/^\/+/, "");
    if (!clean) return;
    keys.add(clean);
    try {
      const decoded = decodeURIComponent(clean);
      if (decoded) keys.add(decoded);
    } catch {
      // Ignore malformed percent encoding
    }
  };
  keys.add(trimmed);
  const hIdx = trimmed.indexOf("#");
  const withoutHash = hIdx >= 0 ? trimmed.slice(0, hIdx) : trimmed;
  if (withoutHash) keys.add(withoutHash);
  const qIdx = withoutHash.indexOf("?");
  const withoutQuery = qIdx >= 0 ? withoutHash.slice(0, qIdx) : withoutHash;
  if (withoutQuery) keys.add(withoutQuery);
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
    try {
      addDecodedPath(new URL(trimmed).pathname);
    } catch {
      // Ignore invalid URL
    }
  } else if (withoutQuery.startsWith("/blob/")) {
    addDecodedPath(withoutQuery.slice("/blob/".length));
  }
  return [...keys];
}

export function registerFriendsMediaRewriteHooks(payload: MediaRewriteUrlsPayload): void {
  payload.lightContributors.push({
    id: "friends",
    async run({ db, nowIso, opts, helpers }) {
      const rawDb = db as unknown as D1Database;
      let rows: Array<{ id: number; avatar_url: string }>;
      try {
        const res = await rawDb
          .prepare("SELECT id, avatar_url FROM friends WHERE avatar_url != ''")
          .all<{ id: number; avatar_url: string }>();
        rows = res.results ?? [];
      } catch (err) {
        if (isMissingTableError(err)) return 0;
        throw err;
      }
      const stmts: D1PreparedStatement[] = [];
      for (const f of rows) {
        const next = helpers.rewriteSingleMediaUrl(f.avatar_url, opts);
        if (next !== f.avatar_url) {
          stmts.push(
            rawDb
              .prepare("UPDATE friends SET avatar_url = ?, updated_at = ? WHERE id = ?")
              .bind(next, nowIso, f.id),
          );
        }
      }
      await helpers.flushStatements(db, stmts);
      return stmts.length;
    },
  });
}
