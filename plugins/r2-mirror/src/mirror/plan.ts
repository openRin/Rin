import { fetchSiteContextFast, isMissingTableError } from "@openrin/blog-core/fast-reader";
import { buildLocalizedPath } from "@openrin/i18n/routing";
import { type RinEnv, resolveMirrorBucket } from "@openrin/server";
import { buildCorePaths, entryToLocalizedPaths, publicPathToR2Key } from "./paths.ts";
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

function collectHintEntryIds(hint: MirrorMutationHint): number[] {
  const raw = hint.entryIds?.length ? hint.entryIds : hint.entryId ? [hint.entryId] : [];
  const seen = new Set<number>();
  const ids: number[] = [];
  for (const id of raw) {
    if (Number.isSafeInteger(id) && id > 0 && !seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }
  return ids;
}

function chunkIds(ids: readonly number[], size = 80): number[][] {
  const chunks: number[][] = [];
  for (let i = 0; i < ids.length; i += size) {
    chunks.push(ids.slice(i, i + size));
  }
  return chunks;
}

async function loadCategorySlugs(db: D1Database): Promise<string[]> {
  try {
    const res = await db
      .prepare("SELECT slug FROM categories ORDER BY sort_order ASC, id ASC")
      .all<{ slug: string }>();
    return (res.results ?? []).map((r) => r.slug).filter(Boolean);
  } catch (err) {
    if (isMissingTableError(err)) return [];
    throw err;
  }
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
    const targetEntryIds = collectHintEntryIds(hint);
    if (targetEntryIds.length === 0) {
      return prepareMirrorPlan(env, { scope: "full" }, d1Bookmark);
    }
    const idChunks = chunkIds(targetEntryIds);
    const batchRes = await db.batch(
      idChunks.map((chunk) =>
        db
          .prepare(
            `SELECT slug, type FROM entries WHERE id IN (${chunk.map(() => "?").join(", ")}) AND ${PUBLISHED_SQL}`,
          )
          .bind(...chunk),
      ),
    );
    for (const res of batchRes) {
      for (const row of (res?.results ?? []) as Array<{ slug: string; type: "post" | "page" }>) {
        for (const p of entryToLocalizedPaths(row, enabledLocales, defaultLocale)) {
          pathsToWrite.add(p);
        }
      }
    }
  } else if (hint.scope === "entry") {
    const targetEntryIds = collectHintEntryIds(hint);
    const idChunks = chunkIds(targetEntryIds);
    const entryStmts = idChunks.map((chunk) =>
      db
        .prepare(
          `SELECT id, slug, type FROM entries WHERE id IN (${chunk.map(() => "?").join(", ")}) AND ${PUBLISHED_SQL}`,
        )
        .bind(...chunk),
    );
    const tagStmts = idChunks.map((chunk) =>
      db
        .prepare(
          `SELECT DISTINCT t.slug FROM tags t INNER JOIN entry_tags et ON et.tag_id = t.id WHERE et.entry_id IN (${chunk.map(() => "?").join(", ")})`,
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
    const entries: Array<{ id: number; slug: string; type: "post" | "page" }> = [];
    for (let i = 0; i < entryStmts.length; i += 1) {
      for (const row of (batchRes[1 + i]?.results ?? []) as Array<{
        id: number;
        slug: string;
        type: "post" | "page";
      }>) {
        entries.push(row);
      }
    }
    const entriesById = new Map(entries.map((e) => [e.id, e]));
    let hasMissingEntry = targetEntryIds.length === 0;
    let hadPrevPostKey = false;
    const allNewEntryPaths: string[] = [];
    for (const id of targetEntryIds) {
      const entryIdStr = String(id);
      const prevEntryKeys = entryKeys[entryIdStr] ?? [];
      if (prevEntryKeys.some((k) => k.startsWith("post/") || k.includes("/post/"))) {
        hadPrevPostKey = true;
      }
      const entry = entriesById.get(id) ?? null;
      const newEntryPaths = entry
        ? entryToLocalizedPaths(entry, enabledLocales, defaultLocale)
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
          entry.type === "page"
            ? lp(`/${entry.slug}`, defaultLocale)
            : lp(`/post/${entry.slug}`, defaultLocale),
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
          !p.endsWith("/friends") &&
          !p.endsWith("/search") &&
          !(!hasMissingEntry && p.endsWith("/tags"))
        ) {
          pathsToWrite.add(p);
        }
      }
      for (let i = 0; i < tagStmts.length; i += 1) {
        for (const row of (batchRes[1 + entryStmts.length + i]?.results ?? []) as Array<{
          slug: string;
        }>) {
          for (const loc of enabledLocales) pathsToWrite.add(lp(`/tags/${row.slug}`, loc));
        }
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
