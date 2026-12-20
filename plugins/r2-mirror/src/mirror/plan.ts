import { buildEntryPath, getPostPermalinkFormatFromSite } from "@openrin/blog-core/contracts";
import { fetchSiteContextFast } from "@openrin/blog-core/fast-reader";
import { buildLocalizedPath } from "@openrin/i18n/routing";
import { type RinEnv, resolveMirrorBucket } from "@openrin/server";
import {
  buildCorePaths,
  buildMomentsPaths,
  entryToLocalizedPaths,
  isNoOpMirrorHint,
  MOMENTS_PAGE_SIZE,
  publicPathToR2Key,
} from "./paths.ts";
import {
  applyTagPlanRows,
  chunkIds,
  collectHintEntryIds,
  loadCategorySlugs,
  loadMomentsCount,
  MOMENTS_MIRROR_KEY_RE,
} from "./plan-queries.ts";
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
  if (!mirror || isNoOpMirrorHint(hint)) return null;

  const db = resolveMirrorDb(env.DB, d1Bookmark);
  const manifest = hint.scope === "full" ? null : await readMirrorManifest(mirror.bucket);

  if (hint.scope === "full" || !manifest) {
    const prev = await readMirrorManifest(mirror.bucket);
    const site = await fetchSiteContextFast(db);
    const permalinkFormat = getPostPermalinkFormatFromSite(site);
    const [entriesRes, tagsRes] = await db.batch([
      db.prepare(
        `SELECT id, slug, type, listed, published_at, updated_at FROM entries WHERE ${PUBLISHED_SQL}`,
      ),
      db.prepare(
        `SELECT t.slug, COUNT(DISTINCT e.id) AS cnt FROM tags t INNER JOIN entry_tags et ON et.tag_id = t.id INNER JOIN entries e ON e.id = et.entry_id WHERE e.type = 'post' AND e.listed = 1 AND e.${PUBLISHED_SQL} GROUP BY t.slug`,
      ),
    ]);
    const entries = (entriesRes?.results ?? []) as PublishedEntryRow[];
    const listedPosts = entries.filter((e) => e.type === "post" && Boolean(e.listed)).length;
    const { enabledLocales, defaultLocale } = site.i18n;
    const paths = new Set(
      buildCorePaths(enabledLocales, defaultLocale, listedPosts, site.pageSize, site.modules),
    );
    applyTagPlanRows({
      rows: (tagsRes?.results ?? []) as Array<{ slug: string; cnt?: number }>,
      locales: enabledLocales,
      defaultLocale,
      pageSize: site.pageSize,
      pathsToWrite: paths,
    });
    if (site.modules.moments) {
      const totalMoments = await loadMomentsCount(db as unknown as D1Database);
      for (const p of buildMomentsPaths(
        enabledLocales,
        defaultLocale,
        totalMoments,
        MOMENTS_PAGE_SIZE,
      )) {
        paths.add(p);
      }
    }
    if (site.modules.categories) {
      const catSlugs = await loadCategorySlugs(db as unknown as D1Database);
      for (const slug of catSlugs) {
        for (const loc of enabledLocales) {
          paths.add(
            buildLocalizedPath(`/categories/${slug}`, loc as never, defaultLocale as never),
          );
        }
      }
    }
    const entryKeys: Record<string, string[]> = {};
    for (const entry of entries) {
      const ePaths = entryToLocalizedPaths(entry, enabledLocales, defaultLocale, permalinkFormat);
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
  const permalinkFormat = getPostPermalinkFormatFromSite(site);
  const { enabledLocales, defaultLocale } = site.i18n;
  const lp = (p: string, loc: string) =>
    buildLocalizedPath(p, loc as never, defaultLocale as never);
  const pathsToWrite = new Set<string>();
  const keysToDelete = new Set<string>();
  const keySet = new Set(manifest.keys);
  const entryKeys = { ...manifest.entryKeys };

  if (hint.scope === "moments") {
    const enabled = Boolean(site.modules.moments);
    const totalMoments = enabled ? await loadMomentsCount(db as unknown as D1Database) : 0;
    const plannedPaths = enabled
      ? buildMomentsPaths(enabledLocales, defaultLocale, totalMoments, MOMENTS_PAGE_SIZE)
      : [];
    const plannedKeys = new Set(plannedPaths.map(publicPathToR2Key));
    for (const p of plannedPaths) {
      pathsToWrite.add(p);
    }
    for (const existingKey of manifest.keys) {
      if (MOMENTS_MIRROR_KEY_RE.test(existingKey) && !plannedKeys.has(existingKey)) {
        keysToDelete.add(existingKey);
      }
    }
  } else if (hint.scope === "friends") {
    const enabled = Boolean(site.modules.friends);
    for (const loc of enabledLocales) {
      const p = lp("/friends", loc);
      if (enabled) pathsToWrite.add(p);
      else keysToDelete.add(publicPathToR2Key(p));
    }
  } else if (hint.scope === "comment") {
    const targetEntryIds = collectHintEntryIds(hint);
    if (targetEntryIds.length === 0) {
      return null;
    }
    const idChunks = chunkIds(targetEntryIds);
    const batchRes = await db.batch(
      idChunks.map((chunk) =>
        db
          .prepare(
            `SELECT id, slug, type, published_at, updated_at FROM entries WHERE id IN (${chunk.map(() => "?").join(", ")}) AND ${PUBLISHED_SQL}`,
          )
          .bind(...chunk),
      ),
    );
    for (const res of batchRes) {
      for (const row of (res?.results ?? []) as Array<{
        id: number;
        slug: string;
        type: "post" | "page";
        published_at?: string | null;
        updated_at?: string | null;
      }>) {
        for (const p of entryToLocalizedPaths(
          row,
          enabledLocales,
          defaultLocale,
          permalinkFormat,
        )) {
          pathsToWrite.add(p);
        }
      }
    }
  } else if (hint.scope === "entry") {
    const targetEntryIds = collectHintEntryIds(hint);
    if (targetEntryIds.length === 0) {
      return null;
    }
    const idChunks = chunkIds(targetEntryIds);
    const entryStmts = idChunks.map((chunk) =>
      db
        .prepare(
          `SELECT id, slug, type, published_at, updated_at FROM entries WHERE id IN (${chunk.map(() => "?").join(", ")}) AND ${PUBLISHED_SQL}`,
        )
        .bind(...chunk),
    );
    const tagStmts = idChunks.map((chunk) =>
      db
        .prepare(
          `SELECT t.slug, COUNT(DISTINCT e.id) AS cnt FROM tags t INNER JOIN entry_tags et ON et.tag_id = t.id INNER JOIN entries e ON e.id = et.entry_id WHERE t.id IN (SELECT tag_id FROM entry_tags WHERE entry_id IN (${chunk.map(() => "?").join(", ")})) AND e.type = 'post' AND e.listed = 1 AND e.${PUBLISHED_SQL} GROUP BY t.slug`,
        )
        .bind(...chunk),
    );
    const batchRes = await db.batch([
      db.prepare(
        `SELECT COUNT(*) AS cnt FROM entries WHERE type = 'post' AND listed = 1 AND ${PUBLISHED_SQL}`,
      ),
      ...entryStmts,
      ...tagStmts,
    ]);
    const countRow = batchRes[0];
    const entries: Array<{
      id: number;
      slug: string;
      type: "post" | "page";
      published_at?: string | null;
      updated_at?: string | null;
    }> = [];
    for (let i = 0; i < entryStmts.length; i += 1) {
      for (const row of (batchRes[1 + i]?.results ?? []) as Array<{
        id: number;
        slug: string;
        type: "post" | "page";
        published_at?: string | null;
        updated_at?: string | null;
      }>) {
        entries.push(row);
      }
    }
    const entriesById = new Map(entries.map((e) => [e.id, e]));
    let hasMissingEntry = false;
    let hadPrevPostKey = false;
    const allNewEntryPaths: string[] = [];
    for (const id of targetEntryIds) {
      const entryIdStr = String(id);
      const prevEntryKeys = entryKeys[entryIdStr] ?? [];
      if (
        prevEntryKeys.some((k) =>
          /^(?:[a-z]{2}(?:-[a-z]{2})?\/)?(?:posts?\/|\d{4}\/\d{2}\/)/i.test(k),
        )
      ) {
        hadPrevPostKey = true;
      }
      const entry = entriesById.get(id) ?? null;
      const newEntryPaths = entry
        ? entryToLocalizedPaths(entry, enabledLocales, defaultLocale, permalinkFormat)
        : [];
      const newEntryKeys = newEntryPaths.map(publicPathToR2Key);
      for (const oldKey of prevEntryKeys) {
        if (!newEntryKeys.includes(oldKey)) keysToDelete.add(oldKey);
      }
      if (newEntryKeys.length > 0) {
        entryKeys[entryIdStr] = newEntryKeys;
        allNewEntryPaths.push(...newEntryPaths);
      } else {
        delete entryKeys[entryIdStr];
        hasMissingEntry = true;
      }
    }
    const isPureStaticPageUpdate =
      !hasMissingEntry &&
      entries.length > 0 &&
      entries.every((e) => e.type === "page") &&
      !hadPrevPostKey;
    if (isPureStaticPageUpdate) {
      for (const p of allNewEntryPaths) pathsToWrite.add(p);
      pathsToWrite.add("/sitemap.xml");
    } else {
      const listedPosts = Number(
        (countRow?.results?.[0] as { cnt?: number } | undefined)?.cnt ?? 0,
      );
      pathsToWrite.add(lp("/", defaultLocale));
      for (const entry of entries) {
        pathsToWrite.add(
          lp(
            buildEntryPath(
              {
                id: entry.id,
                slug: entry.slug,
                type: entry.type,
                publishedAt: entry.published_at,
                updatedAt: entry.updated_at,
              },
              permalinkFormat,
            ),
            defaultLocale,
          ),
        );
      }
      pathsToWrite.add(lp("/archive", defaultLocale));
      for (const loc of enabledLocales) {
        if (loc !== defaultLocale) pathsToWrite.add(lp("/", loc));
      }
      for (const p of allNewEntryPaths) pathsToWrite.add(p);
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
          !/\/moments\/page\/\d+$/.test(p) &&
          !p.endsWith("/friends") &&
          !p.endsWith("/search") &&
          !(!hasMissingEntry && p.endsWith("/tags"))
        ) {
          pathsToWrite.add(p);
        }
      }
      for (let i = 0; i < tagStmts.length; i += 1) {
        applyTagPlanRows({
          rows: (batchRes[1 + entryStmts.length + i]?.results ?? []) as Array<{
            slug: string;
            cnt?: number;
          }>,
          locales: enabledLocales,
          defaultLocale,
          pageSize: site.pageSize,
          pathsToWrite,
          manifestKeys: manifest.keys,
          keysToDelete,
        });
      }
      if (hasMissingEntry) {
        for (const loc of enabledLocales) pathsToWrite.add(lp("/tags", loc));
      }
      if (site.modules.categories) {
        const catSlugs = await loadCategorySlugs(db as unknown as D1Database);
        for (const slug of catSlugs) {
          for (const loc of enabledLocales) pathsToWrite.add(lp(`/categories/${slug}`, loc));
        }
      }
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
