import { sanitizeAvatarUrl, sanitizeHttpUrl } from "@openrin/blog-core";
import type { ImportResultDTO } from "@openrin/blog-core/contracts";
import {
  batchStatements,
  chunkArray,
  prepInsert,
  prepSql,
  prepUpdate,
  type RinDatabase,
  type SqlQuery,
  sql,
  type TableRow,
} from "@openrin/db";
import type { RinArchiveComment, RinArchiveFriend, RinArchiveMoment } from "./archive.ts";
import { toIsoDate } from "./importer-parsers.ts";

// Each select returns a typed destination. A single run fills them in statement order.
export function createImportReads(db: RinDatabase) {
  const statements: D1PreparedStatement[] = [];
  const destinations: unknown[][] = [];
  function select<T>(queries: SqlQuery[]) {
    const rows: T[] = [];
    for (const query of queries) {
      statements.push(prepSql(db, query));
      destinations.push(rows);
    }
    return rows;
  }
  function selectIn<T>(values: (string | number)[], query: (list: SqlQuery) => SqlQuery) {
    const chunks = chunkArray([...new Set(values)], 80);
    return select<T>(chunks.map((chunk) => query(sql.in(chunk))));
  }
  async function run(writes: D1PreparedStatement[] = []) {
    const results = await batchStatements(db, [...writes, ...statements], 50);
    for (const [index, rows] of destinations.entries()) {
      for (const row of results[writes.length + index]?.results ?? []) rows.push(row);
    }
  }
  return { select, selectIn, run };
}

export function parsePositiveFeedId(raw: unknown): number | null {
  const value = typeof raw === "string" && /^[1-9]\d*$/.test(raw.trim()) ? Number(raw) : raw;
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
}

export function normalizeSiteUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, "").toLowerCase();
}

export function normalizeTs(raw?: string | null): string {
  if (!raw) return "";
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? raw.trim() : date.toISOString().slice(0, 19);
}

function text(value: unknown) {
  return typeof value === "string" ? value : "";
}

function approvalStatus(flag?: number | boolean) {
  return Number(flag ?? 1) === 1 ? "approved" : "pending";
}

interface ImportContext {
  db: RinDatabase;
  userId: number;
  nowIso: string;
  stats: ImportResultDTO;
  url: (ref: string, directory?: string) => string;
  markdown: (content: string, directory?: string) => string;
}

export function prepareFriends(
  { db, url, nowIso, stats }: ImportContext,
  friends: RinArchiveFriend[],
  existing: { site_url: string }[],
) {
  const seen = new Set(existing.map((row) => normalizeSiteUrl(row.site_url)));
  const statements: D1PreparedStatement[] = [];
  for (const friend of friends) {
    const name = text(friend.name).trim();
    const site = sanitizeHttpUrl(text(friend.url));
    const avatar = sanitizeAvatarUrl(url(text(friend.avatar).trim(), friend.baseDir));
    const normalized = normalizeSiteUrl(site ?? "");
    if (!name || !site || !avatar || seen.has(normalized)) {
      stats.skipped++;
      continue;
    }
    seen.add(normalized);
    const row = {
      name,
      description: text(friend.desc),
      avatar_url: avatar,
      site_url: site,
      rss_url: sanitizeHttpUrl(text(friend.rssUrl)),
      status: friend.status ?? approvalStatus(friend.accepted),
      health_status: "unknown",
      sort_order: Number(friend.sortOrder ?? 0) || 0,
      created_at: nowIso,
      updated_at: nowIso,
    };
    statements.push(prepInsert(db, "friends", row, { returning: true }));
    stats.importedFriends++;
  }
  return statements;
}

export function prepareMoments(
  { db, userId, url, markdown, nowIso, stats }: ImportContext,
  moments: RinArchiveMoment[],
  existing: { content_md: string; created_at: string }[],
) {
  const key = (content: string, date: string | null) => `${content.trim()}\0${normalizeTs(date)}`;
  const dated = new Set(existing.map((row) => key(row.content_md, row.created_at)));
  const contents = new Set(existing.map((row) => row.content_md.trim()));
  const statements: D1PreparedStatement[] = [];

  for (const moment of moments) {
    const { baseDir, mediaUrls } = moment;
    const content = markdown(text(moment.content).trim(), baseDir);
    const created = toIsoDate(text(moment.createdAt));
    const duplicate = created ? dated.has(key(content, created)) : contents.has(content.trim());
    if (!content || duplicate) {
      stats.skipped++;
      continue;
    }
    dated.add(key(content, created));
    contents.add(content.trim());

    const media = Array.isArray(mediaUrls) ? mediaUrls.map((ref) => url(ref, baseDir)) : [];
    const translations: Record<string, { contentMd: string; renderedHtml: string }> = {};
    for (const [locale, translation] of Object.entries(moment.translations ?? {})) {
      const contentMd = markdown(translation.contentMd ?? "", baseDir);
      if (contentMd) translations[locale] = { contentMd, renderedHtml: "" };
    }
    const row = {
      author_id: userId,
      content_md: content,
      rendered_html: "",
      media_json: JSON.stringify(media),
      translations_json: JSON.stringify(translations),
      created_at: created ?? nowIso,
      updated_at: nowIso,
    };
    statements.push(prepInsert(db, "moments", row, { returning: true }));
    stats.importedMoments++;
  }
  return statements;
}

type CommentAuthor = Pick<TableRow<"users">, "id" | "username" | "display_name">;
type ExistingComment = Pick<
  TableRow<"comments">,
  "id" | "entry_id" | "user_id" | "guest_name" | "content" | "created_at"
> & {
  user_display_name?: string | null;
};

function commentIndex(rows: ExistingComment[], users: CommentAuthor[]) {
  const displayNames = new Map(users.map((user) => [user.id, user.display_name]));
  const index = new Map<string, number>();
  for (const row of rows) {
    const prefix = `${row.entry_id}\0${row.content.trim()}\0`;
    index.set(prefix + normalizeTs(row.created_at), row.id);
    const author =
      row.user_display_name ||
      (row.user_id && displayNames.get(row.user_id)) ||
      row.guest_name ||
      "Guest";
    const fallback = prefix + author.trim().toLowerCase();
    if (!index.has(fallback)) index.set(fallback, row.id);
  }
  return index;
}

export async function importComments(
  { db, stats, nowIso }: Pick<ImportContext, "db" | "stats" | "nowIso">,
  comments: RinArchiveComment[],
  links: {
    users: CommentAuthor[];
    existingIds: number[];
    entryByFeed: ReadonlyMap<number, number>;
    entryBySlug: ReadonlyMap<string, number>;
    children: D1PreparedStatement[];
  },
) {
  const { users, existingIds, entryByFeed, entryBySlug, children } = links;
  // Batch the duplicate lookup with entry translations, tags and FTS writes.
  const reads = createImportReads(db);
  const existing = reads.selectIn<ExistingComment>(
    existingIds,
    (list) => sql`
    SELECT c.id, c.entry_id, c.user_id, c.guest_name, c.content, c.created_at,
           u.display_name AS user_display_name
    FROM comments c LEFT JOIN users u ON u.id = c.user_id WHERE c.entry_id IN ${list}`,
  );
  await reads.run(children);
  const authors = new Map(users.map((user) => [user.username, user]));
  const duplicates = commentIndex(existing, users);
  const commentIds = new Map<number, number>();
  const pending: Array<{
    oldId?: number;
    parentId: number | null;
    row: Partial<TableRow<"comments">>;
  }> = [];

  for (const comment of comments) {
    const feedId = parsePositiveFeedId(comment.feedId);
    const entryId = (feedId && entryByFeed.get(feedId)) ?? entryBySlug.get(text(comment.entrySlug));
    const content = text(comment.content).trim();
    if (!entryId || entryId < 0 || !content) {
      stats.skipped++;
      continue;
    }

    const created = toIsoDate(text(comment.createdAt));
    const guest = text(comment.guestName).trim() || "Guest";
    const prefix = `${entryId}\0${content}\0`;
    const match =
      (created ? duplicates.get(prefix + normalizeTs(created)) : undefined) ??
      duplicates.get(prefix + guest.toLowerCase());
    const oldId = typeof comment.id === "number" ? comment.id : undefined;
    if (match !== undefined) {
      if (oldId !== undefined) commentIds.set(oldId, match);
      stats.skipped++;
      continue;
    }

    const author = authors.get(text(comment.authorUsername));
    const status = comment.status === "spam" ? "rejected" : comment.status;
    const parentId =
      typeof comment.parentId === "number" && comment.parentId > 0 ? comment.parentId : null;
    pending.push({
      oldId,
      parentId,
      row: {
        entry_id: entryId,
        user_id: author?.id ?? null,
        guest_name: author ? "" : guest,
        guest_email: text(comment.guestEmail),
        guest_website: sanitizeHttpUrl(text(comment.guestWebsite)) ?? "",
        content,
        status: status ?? approvalStatus(comment.approved),
        created_at: created ?? nowIso,
        updated_at: nowIso,
      },
    });
  }

  // Insert parents before replies. If only cycles or missing parents remain, link them afterwards.
  let remaining = pending;
  let approved = false;
  const deferred: { id: number; parentId: number }[] = [];
  while (remaining.length) {
    const groups = Map.groupBy(
      remaining,
      ({ parentId }) => parentId === null || commentIds.has(parentId),
    );
    const ready = groups.get(true);
    const wave = ready ?? remaining;
    remaining = ready ? (groups.get(false) ?? []) : [];
    for (const chunk of chunkArray(wave, 50)) {
      const statements = chunk.map(({ row, parentId }) => {
        row.parent_id = parentId === null ? null : (commentIds.get(parentId) ?? null);
        return prepInsert(db, "comments", row, { returning: true });
      });
      const results = await db.batch<{ id: number }>(statements);
      for (const [index, { oldId, parentId, row }] of chunk.entries()) {
        const inserted = results[index]?.results?.[0];
        if (!inserted) continue;
        if (oldId !== undefined) commentIds.set(oldId, inserted.id);
        if (parentId !== null && !commentIds.has(parentId)) {
          deferred.push({ id: inserted.id, parentId });
        }
        if (row.status === "approved") approved = true;
        stats.importedComments++;
      }
    }
  }

  const updates: D1PreparedStatement[] = [];
  for (const { id, parentId } of deferred) {
    const parent = commentIds.get(parentId);
    if (parent && parent !== id) {
      updates.push(prepUpdate(db, "comments", { parent_id: parent }, { id }));
    }
  }
  return { approved, updates };
}
