import { sanitizeAvatarUrl, sanitizeHttpUrl } from "@openrin/blog-core";
import type { ImportResultDTO } from "@openrin/blog-core/contracts";
import { prepareCacheEpochBumpStatement } from "@openrin/core";
import {
  batchStatements,
  prepInsert,
  prepUpdate,
  type RinDatabase,
  type TableRow,
} from "@openrin/db";
import type { RinArchiveData } from "./archive.ts";
import { resolveArchiveRefUrl } from "./archive-yaml.ts";
import {
  BATCH_CHUNK_SIZE,
  normalizeSiteUrl,
  normalizeTs,
  parsePositiveFeedId,
} from "./importer-archive-utils.ts";
import { toIsoDate } from "./importer-parsers.ts";

export function prepareArchiveFriends(params: {
  db: RinDatabase;
  archive: RinArchiveData;
  existingFriendRows: Array<{ site_url: string }>;
  zipPathToUploadedUrl: ReadonlyMap<string, string>;
  urlRewriteMap: ReadonlyMap<string, string>;
  stats: ImportResultDTO;
}): D1PreparedStatement[] {
  const { db, archive, existingFriendRows, zipPathToUploadedUrl, urlRewriteMap, stats } = params;
  const friendStmts: D1PreparedStatement[] = [];
  if (archive.friends.length === 0) return friendStmts;

  const existingFriendUrls = new Set(existingFriendRows.map((fr) => normalizeSiteUrl(fr.site_url)));
  const nowIso = new Date().toISOString();

  for (const fr of archive.friends) {
    const name = typeof fr.name === "string" ? fr.name.trim() : "";
    const siteUrl = typeof fr.url === "string" ? sanitizeHttpUrl(fr.url) : null;
    const rawAvatar = typeof fr.avatar === "string" ? fr.avatar.trim() : "";
    const resolvedAvatar = rawAvatar
      ? resolveArchiveRefUrl(rawAvatar, fr.baseDir ?? "", zipPathToUploadedUrl, urlRewriteMap)
      : "";
    const avatarUrl = resolvedAvatar ? sanitizeAvatarUrl(resolvedAvatar) : null;
    if (!name || !siteUrl || !avatarUrl) {
      stats.skipped += 1;
      continue;
    }
    const normUrl = normalizeSiteUrl(siteUrl);
    if (existingFriendUrls.has(normUrl)) {
      stats.skipped += 1;
      continue;
    }
    existingFriendUrls.add(normUrl);
    const rssUrl = typeof fr.rssUrl === "string" ? sanitizeHttpUrl(fr.rssUrl) : null;
    const friendStatus = fr.status ?? (Number(fr.accepted ?? 1) === 1 ? "approved" : "pending");
    friendStmts.push(
      prepInsert(
        db,
        "friends",
        {
          name,
          description: typeof fr.desc === "string" ? fr.desc : "",
          avatar_url: avatarUrl,
          site_url: siteUrl,
          rss_url: rssUrl,
          status: friendStatus,
          health_status: "unknown",
          sort_order: Number(fr.sortOrder ?? 0) || 0,
          created_at: nowIso,
          updated_at: nowIso,
        },
        { returning: true },
      ),
    );
    stats.importedFriends += 1;
  }

  return friendStmts;
}

export async function importArchiveComments(params: {
  db: RinDatabase;
  archive: RinArchiveData;
  allUsers: Array<{ id: number; username: string; display_name: string }>;
  existingCommentRowsList: Array<
    Array<{
      id: number;
      entry_id: number;
      user_id: number | null;
      guest_name: string;
      content: string;
      created_at: string;
      user_display_name?: string | null;
    }>
  >;
  feedIdToEntryId: ReadonlyMap<number, number>;
  existingEntryIdBySlug: ReadonlyMap<string, number>;
  nowIso: string;
  stats: ImportResultDTO;
  hasPriorPublicChange?: boolean;
}): Promise<{ hasPublicChange: boolean }> {
  const {
    db,
    archive,
    allUsers,
    existingCommentRowsList,
    feedIdToEntryId,
    existingEntryIdBySlug,
    nowIso,
    stats,
    hasPriorPublicChange = false,
  } = params;

  const userByUsername = new Map(allUsers.map((u) => [u.username, u]));
  const userDisplayById = new Map(allUsers.map((u) => [u.id, u.display_name]));

  const existingCommentsByKey = new Map<string, number>();
  for (const existingCommentRows of existingCommentRowsList) {
    for (const row of existingCommentRows) {
      const tsKey = `${row.entry_id}\0${row.content.trim()}\0${normalizeTs(row.created_at)}`;
      existingCommentsByKey.set(tsKey, row.id);
      const authorName =
        row.user_display_name ||
        (row.user_id ? userDisplayById.get(row.user_id) : undefined) ||
        row.guest_name ||
        "Guest";
      const fallbackKey = `${row.entry_id}\0${row.content.trim()}\0${authorName.trim().toLowerCase()}`;
      if (!existingCommentsByKey.has(fallbackKey)) {
        existingCommentsByKey.set(fallbackKey, row.id);
      }
    }
  }

  const oldCommentIdToNewId = new Map<number, number>();
  interface PendingComment {
    oldId?: number;
    entryId: number;
    userId: number | null;
    oldParentId: number | null;
    guestName: string;
    guestEmail: string;
    guestWebsite: string;
    content: string;
    status: "pending" | "approved" | "rejected";
    createdAt: string;
    tsKey: string | null;
    fallbackKey: string;
  }
  const pending: PendingComment[] = [];

  for (const cm of archive.comments) {
    const parsedFeedId = parsePositiveFeedId(cm.feedId);
    const slugFallbackId =
      typeof cm.entrySlug === "string" && cm.entrySlug
        ? existingEntryIdBySlug.get(cm.entrySlug)
        : undefined;
    const targetEntryId =
      (parsedFeedId !== null ? feedIdToEntryId.get(parsedFeedId) : undefined) ??
      (slugFallbackId !== undefined && slugFallbackId > 0 ? slugFallbackId : undefined);
    const content = typeof cm.content === "string" ? cm.content.trim() : "";
    if (!targetEntryId || !content) {
      stats.skipped += 1;
      continue;
    }
    const createdAtIso = cm.createdAt ? toIsoDate(cm.createdAt) : null;
    const guestNameRaw =
      typeof cm.guestName === "string" && cm.guestName.trim() ? cm.guestName.trim() : "Guest";
    const tsKey = createdAtIso
      ? `${targetEntryId}\0${content}\0${normalizeTs(createdAtIso)}`
      : null;
    const fallbackKey = `${targetEntryId}\0${content}\0${guestNameRaw.toLowerCase()}`;
    const existingId =
      (tsKey ? existingCommentsByKey.get(tsKey) : undefined) ??
      existingCommentsByKey.get(fallbackKey);

    if (existingId !== undefined) {
      if (typeof cm.id === "number") {
        oldCommentIdToNewId.set(cm.id, existingId);
      }
      stats.skipped += 1;
      continue;
    }

    const matchedUser = cm.authorUsername ? userByUsername.get(cm.authorUsername) : undefined;
    const oldParentId = typeof cm.parentId === "number" && cm.parentId > 0 ? cm.parentId : null;
    const rawStatus = cm.status === "spam" ? "rejected" : cm.status;
    const commentStatus: "pending" | "approved" | "rejected" =
      rawStatus ?? (Number(cm.approved ?? 1) === 1 ? "approved" : "pending");

    pending.push({
      oldId: typeof cm.id === "number" ? cm.id : undefined,
      entryId: targetEntryId,
      userId: matchedUser?.id ?? null,
      oldParentId,
      guestName: matchedUser ? "" : guestNameRaw,
      guestEmail: typeof cm.guestEmail === "string" ? cm.guestEmail : "",
      guestWebsite:
        typeof cm.guestWebsite === "string" ? (sanitizeHttpUrl(cm.guestWebsite) ?? "") : "",
      content,
      status: commentStatus,
      createdAt: createdAtIso ?? nowIso,
      tsKey,
      fallbackKey,
    });
  }

  let remaining = pending;
  const deferredParents: Array<{ newId: number; oldParentId: number }> = [];
  let importedApprovedComments = 0;

  while (remaining.length > 0) {
    const ready: PendingComment[] = [];
    const nextRemaining: PendingComment[] = [];
    for (const item of remaining) {
      if (item.oldParentId === null || oldCommentIdToNewId.has(item.oldParentId)) {
        ready.push(item);
      } else {
        nextRemaining.push(item);
      }
    }

    const wave = ready.length > 0 ? ready : remaining;
    if (ready.length === 0) remaining = [];
    else remaining = nextRemaining;

    for (let start = 0; start < wave.length; start += BATCH_CHUNK_SIZE) {
      const chunk = wave.slice(start, start + BATCH_CHUNK_SIZE);
      const res = await db.batch(
        chunk.map((item) =>
          prepInsert(
            db,
            "comments",
            {
              entry_id: item.entryId,
              user_id: item.userId,
              parent_id:
                item.oldParentId !== null
                  ? (oldCommentIdToNewId.get(item.oldParentId) ?? null)
                  : null,
              guest_name: item.guestName,
              guest_email: item.guestEmail,
              guest_website: item.guestWebsite,
              content: item.content,
              status: item.status,
              created_at: item.createdAt,
              updated_at: nowIso,
            },
            { returning: true },
          ),
        ),
      );

      for (let j = 0; j < chunk.length; j += 1) {
        const item = chunk[j]!;
        const inserted = res[j]?.results?.[0] as TableRow<"comments"> | undefined;
        if (!inserted) continue;
        if (item.oldId !== undefined) {
          oldCommentIdToNewId.set(item.oldId, inserted.id);
        }
        if (item.oldParentId !== null && !oldCommentIdToNewId.has(item.oldParentId)) {
          deferredParents.push({ newId: inserted.id, oldParentId: item.oldParentId });
        }
        if (item.tsKey) existingCommentsByKey.set(item.tsKey, inserted.id);
        existingCommentsByKey.set(item.fallbackKey, inserted.id);
        stats.importedComments += 1;
        if (item.status === "approved") {
          importedApprovedComments += 1;
        }
      }
    }
  }

  const finalStmts: D1PreparedStatement[] = [];
  for (const item of deferredParents) {
    const resolvedParentId = oldCommentIdToNewId.get(item.oldParentId);
    if (resolvedParentId && resolvedParentId !== item.newId) {
      finalStmts.push(
        prepUpdate(db, "comments", { parent_id: resolvedParentId }, { id: item.newId }),
      );
    }
  }
  const hasPublicChange = hasPriorPublicChange || importedApprovedComments > 0;
  if (hasPublicChange) {
    finalStmts.push(prepareCacheEpochBumpStatement(db, nowIso));
  }
  if (finalStmts.length > 0) {
    await batchStatements(db, finalStmts, 50);
  }
  return { hasPublicChange };
}
