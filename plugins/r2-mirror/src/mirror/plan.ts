import { fetchSiteContextFast } from "@openrin/blog-core/fast-reader";
import { buildLocalizedPath } from "@openrin/i18n/routing";
import { type RinEnv, resolveMirrorBucket } from "@openrin/server";
import {
  buildCorePaths,
  entryToLocalizedPaths,
  isPostMirrorKey,
  publicPathToR2Key,
} from "./paths.ts";
import { readMirrorManifest, resolveMirrorDb } from "./storage.ts";
import { type MirrorMutationHint, PUBLISHED_SQL, type PublishedEntryRow } from "./types.ts";

export interface PreparedMirrorPlan {
  scope: string;
  epoch: number;
  pathsToWrite: string[];
  keysToDelete: string[];
  baseKeys: string[];
  entryKeys: Record<string, string[]>;
}

export async function prepareMirrorPlan(
  env: RinEnv,
  hint: MirrorMutationHint,
  d1Bookmark?: string,
): Promise<PreparedMirrorPlan | null> {
  const mirror = resolveMirrorBucket(env);
  if (!mirror || hint.scope === "none") return null;

  const db = resolveMirrorDb(env.DB, d1Bookmark);
  const manifest = hint.scope === "full" ? null : await readMirrorManifest(mirror.bucket);

  if (hint.scope === "full" || !manifest) {
    const prev = await readMirrorManifest(mirror.bucket);
    const site = await fetchSiteContextFast(db);
    const [entriesRes, tagsRes] = await db.batch([
      db.prepare(`SELECT id, slug, type, listed FROM entries WHERE ${PUBLISHED_SQL}`),
      db.prepare(
        `SELECT DISTINCT t.slug FROM tags t INNER JOIN entry_tags et ON et.tag_id = t.id INNER JOIN entries e ON e.id = et.entry_id WHERE e.type = 'post' AND e.listed = 1 AND e.${PUBLISHED_SQL}`,
      ),
    ]);
    const entries = (entriesRes?.results ?? []) as PublishedEntryRow[];
    const listedPosts = entries.filter((e) => e.type === "post" && Boolean(e.listed)).length;
    const { enabledLocales, defaultLocale } = site.i18n;
    const paths = new Set(
      buildCorePaths(enabledLocales, defaultLocale, listedPosts, site.pageSize, site.modules),
    );
    for (const row of (tagsRes?.results ?? []) as Array<{ slug: string }>) {
      for (const loc of enabledLocales) {
        paths.add(buildLocalizedPath(`/tags/${row.slug}`, loc as never, defaultLocale as never));
      }
    }
    const entryKeys: Record<string, string[]> = {};
    for (const entry of entries) {
      const ePaths = entryToLocalizedPaths(entry, enabledLocales, defaultLocale);
      entryKeys[String(entry.id)] = ePaths.map(publicPathToR2Key);
      for (const p of ePaths) paths.add(p);
    }
    const plannedKeys = new Set([...paths].map(publicPathToR2Key));
    const keysToDelete = (prev?.keys ?? []).filter((k) => !plannedKeys.has(k));
    return {
      scope: "full",
      epoch: site.cacheEpoch,
      pathsToWrite: [...paths],
      keysToDelete,
      baseKeys: [],
      entryKeys,
    };
  }

  const site = await fetchSiteContextFast(db);
  const { enabledLocales, defaultLocale } = site.i18n;
  const lp = (p: string, loc: string) =>
    buildLocalizedPath(p, loc as never, defaultLocale as never);
  const pathsToWrite = new Set<string>();
  const keysToDelete = new Set<string>();
  const keySet = new Set(manifest.keys);
  const entryKeys = { ...manifest.entryKeys };

  if (hint.scope === "moments" || hint.scope === "friends") {
    const enabled = Boolean(site.modules[hint.scope]);
    for (const loc of enabledLocales) {
      const p = lp(`/${hint.scope}`, loc);
      if (enabled) pathsToWrite.add(p);
      else keysToDelete.add(publicPathToR2Key(p));
    }
  } else if (hint.scope === "comment") {
    if (!hint.entryId) {
      return prepareMirrorPlan(env, { scope: "full" }, d1Bookmark);
    }
    const row = await db
      .prepare(`SELECT slug, type FROM entries WHERE id = ? AND ${PUBLISHED_SQL} LIMIT 1`)
      .bind(hint.entryId)
      .first<{ slug: string; type: "post" | "page" }>();
    if (row) {
      for (const p of entryToLocalizedPaths(row, enabledLocales, defaultLocale))
        pathsToWrite.add(p);
    }
  } else if (hint.scope === "entry") {
    const entryIdStr = hint.entryId ? String(hint.entryId) : "";
    const prevEntryKeys = entryIdStr ? (entryKeys[entryIdStr] ?? []) : [];
    const [entryRow, countRow, entryTagsRes] = await db.batch([
      hint.entryId
        ? db
            .prepare(`SELECT id, slug, type FROM entries WHERE id = ? AND ${PUBLISHED_SQL} LIMIT 1`)
            .bind(hint.entryId)
        : db.prepare("SELECT NULL AS id WHERE 0"),
      db.prepare(
        `SELECT COUNT(*) AS cnt FROM entries WHERE type = 'post' AND listed = 1 AND ${PUBLISHED_SQL}`,
      ),
      hint.entryId
        ? db
            .prepare(
              "SELECT t.slug FROM tags t INNER JOIN entry_tags et ON et.tag_id = t.id WHERE et.entry_id = ?",
            )
            .bind(hint.entryId)
        : db.prepare("SELECT NULL AS slug WHERE 0"),
    ]);
    const entry = (entryRow?.results?.[0] ?? null) as {
      id: number;
      slug: string;
      type: "post" | "page";
    } | null;
    if (entry?.type === "page" || prevEntryKeys.some((k) => !isPostMirrorKey(k))) {
      return prepareMirrorPlan(env, { scope: "full" }, d1Bookmark);
    }
    const newEntryPaths = entry ? entryToLocalizedPaths(entry, enabledLocales, defaultLocale) : [];
    const newEntryKeys = newEntryPaths.map(publicPathToR2Key);
    for (const oldKey of prevEntryKeys) {
      if (!newEntryKeys.includes(oldKey)) keysToDelete.add(oldKey);
    }
    if (entryIdStr) {
      if (newEntryKeys.length > 0) entryKeys[entryIdStr] = newEntryKeys;
      else delete entryKeys[entryIdStr];
    }
    const listedPosts = Number((countRow?.results?.[0] as { cnt?: number } | undefined)?.cnt ?? 0);
    pathsToWrite.add(lp("/", defaultLocale));
    if (entry) {
      pathsToWrite.add(lp(`/post/${entry.slug}`, defaultLocale));
    }
    pathsToWrite.add(lp("/archive", defaultLocale));
    for (const loc of enabledLocales) {
      if (loc !== defaultLocale) pathsToWrite.add(lp("/", loc));
    }
    for (const p of newEntryPaths) pathsToWrite.add(p);
    for (const p of buildCorePaths(
      enabledLocales,
      defaultLocale,
      listedPosts,
      site.pageSize,
      site.modules,
    )) {
      if (
        p !== "/robots.txt" &&
        !p.endsWith("/moments") &&
        !p.endsWith("/friends") &&
        !p.endsWith("/search") &&
        !(entry && p.endsWith("/tags"))
      ) {
        pathsToWrite.add(p);
      }
    }
    for (const row of (entryTagsRes?.results ?? []) as Array<{ slug: string }>) {
      for (const loc of enabledLocales) pathsToWrite.add(lp(`/tags/${row.slug}`, loc));
    }
    if (!entry) {
      for (const loc of enabledLocales) pathsToWrite.add(lp("/tags", loc));
    }
  }

  for (const k of keysToDelete) keySet.delete(k);
  return {
    scope: hint.scope,
    epoch: site.cacheEpoch,
    pathsToWrite: [...pathsToWrite],
    keysToDelete: [...keysToDelete],
    baseKeys: [...keySet],
    entryKeys,
  };
}
