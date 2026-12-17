import type { MirrorSyncJobDTO } from "@openrin/contracts";
import { fetchSiteContextFast } from "@openrin/core/fast-reader";
import { buildLocalizedPath } from "@openrin/i18n/routing";
import { type RinEnv, resolveMirrorBucket } from "@openrin/server";
import { handleMetaRequest } from "../handlers/meta.ts";
import { handleSsrRequest } from "../ssr/render-page.tsx";

const MANIFEST_KEY = "_rin_mirror_manifest.json";
const PROGRESS_KEY = "_rin_mirror_progress.json";
const EXACT_FILE_RE =
  /^(?:robots\.txt|sitemap\.xml|rss\.xml|atom\.xml|feed\.json|[a-z]{2}(?:-[a-z]{2})?\/(?:rss\.xml|atom\.xml|feed\.json))$/i;
const FEED_OR_META_PATH_RE =
  /^\/(?:robots\.txt|sitemap\.xml|rss\.xml|atom\.xml|feed\.json|[a-z]{2}(?:-[a-z]{2})?\/(?:rss\.xml|atom\.xml|feed\.json))$/i;
const CONCURRENCY = 6;
const PUBLISHED_SQL =
  "status = 'published' AND (published_at IS NULL OR published_at <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))";

export interface MirrorSyncResult {
  [key: string]: unknown;
  ok: true;
  scope: string;
  written: number;
  deleted: number;
  purged: number;
  durationMs: number;
  skipped?: boolean;
}

export interface MirrorMutationHint {
  scope: "none" | "entry" | "comment" | "moments" | "friends" | "full";
  entryId?: number;
}

interface MirrorManifest {
  epoch: number;
  keys: string[];
  entryKeys: Record<string, string[]>;
}

interface PublishedEntryRow {
  id: number;
  slug: string;
  type: "post" | "page";
  listed: number;
}

export function publicPathToR2Key(pathname: string): string {
  const trimmed = pathname.replace(/^\/+/, "");
  if (!trimmed) return "index.html";
  if (trimmed.endsWith("/")) return `${trimmed}index.html`;
  if (EXACT_FILE_RE.test(trimmed)) return trimmed;
  return `${trimmed}/index.html`;
}

export function r2KeyToPublicUrl(origin: string, key: string): string {
  const base = origin.replace(/\/+$/, "");
  if (key === "index.html") return `${base}/`;
  if (key.endsWith("/index.html")) return `${base}/${key.slice(0, -"/index.html".length)}`;
  return `${base}/${key}`;
}

function isPostMirrorKey(key: string): boolean {
  return /^(?:[a-z]{2}(?:-[a-z]{2})?\/)?post\//i.test(key);
}

function resolveMirrorDb(db: D1Database, d1Bookmark?: string): D1Database {
  return d1Bookmark && typeof db.withSession === "function"
    ? (db.withSession(d1Bookmark) as unknown as D1Database)
    : db;
}

function readPositiveInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

export function parseCacheScopeHeader(raw: string | null): MirrorMutationHint | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (trimmed === "none" || trimmed === "full" || trimmed === "moments" || trimmed === "friends") {
    return { scope: trimmed };
  }
  if (trimmed.startsWith("entry:")) {
    const id = Number(trimmed.slice(6));
    return Number.isSafeInteger(id) && id > 0
      ? { scope: "entry", entryId: id }
      : { scope: "entry" };
  }
  if (trimmed.startsWith("comment:")) {
    const id = Number(trimmed.slice(8));
    return Number.isSafeInteger(id) && id > 0
      ? { scope: "comment", entryId: id }
      : { scope: "comment" };
  }
  return null;
}

export function classifyMirrorMutation(
  pathname: string,
  _method: string,
  body: Record<string, unknown> | null,
): MirrorMutationHint {
  if (
    pathname.startsWith("/api/v1/admin/media") ||
    pathname.startsWith("/api/v1/tokens") ||
    pathname.startsWith("/api/v1/admin/plugins") ||
    pathname.startsWith("/api/v1/admin/ai") ||
    pathname.startsWith("/api/v1/analytics") ||
    pathname.startsWith("/api/v1/admin/analytics") ||
    pathname.startsWith("/api/v1/plugins/analytics-insights") ||
    pathname === "/api/v1/admin/mirror/sync" ||
    pathname.startsWith("/api/v1/admin/migrations")
  ) {
    return { scope: "none" };
  }
  if (pathname === "/api/v1/admin/entries/batch") {
    return { scope: "full" };
  }
  const entryMatch = pathname.match(/^\/api\/v1\/admin\/entries(?:\/(\d+))?/);
  if (entryMatch) {
    if (body?.type === "page" || body?.previousType === "page") {
      return { scope: "full" };
    }
    return {
      scope: "entry",
      entryId: readPositiveInt(body?.id) ?? (entryMatch[1] ? Number(entryMatch[1]) : undefined),
    };
  }
  if (pathname.startsWith("/api/v1/comments") || pathname.startsWith("/api/v1/admin/comments")) {
    const nested = body?.comment as Record<string, unknown> | undefined;
    return {
      scope: "comment",
      entryId: readPositiveInt(body?.entryId) ?? readPositiveInt(nested?.entryId),
    };
  }
  if (pathname.startsWith("/api/v1/moments") || pathname.startsWith("/api/v1/admin/moments")) {
    return { scope: "moments" };
  }
  if (pathname.startsWith("/api/v1/friends") || pathname.startsWith("/api/v1/admin/friends")) {
    return { scope: "friends" };
  }
  return { scope: "full" };
}

async function runBounded<T>(items: readonly T[], fn: (item: T) => Promise<void>): Promise<void> {
  let idx = 0;
  const workers = Array.from({ length: Math.min(CONCURRENCY, items.length) }, async () => {
    while (idx < items.length) {
      const item = items[idx++]!;
      await fn(item);
    }
  });
  await Promise.all(workers);
}

async function renderPathToR2(
  bucket: R2Bucket,
  env: RinEnv,
  origin: string,
  pathname: string,
  d1Bookmark?: string,
): Promise<string | null> {
  const req = new Request(`${origin.replace(/\/+$/, "")}${pathname}`, {
    method: "GET",
    headers: d1Bookmark ? { Cookie: `rin_d1_bm=${d1Bookmark}` } : undefined,
  });
  const isMeta = FEED_OR_META_PATH_RE.test(pathname);
  const res = isMeta ? await handleMetaRequest(req, env) : await handleSsrRequest(req, env);
  if (res.status !== 200) {
    await res.body?.cancel().catch(() => {});
    return null;
  }
  const key = publicPathToR2Key(pathname);
  const bytes = new Uint8Array(await res.arrayBuffer());
  const contentType =
    res.headers.get("content-type") ||
    (pathname === "/robots.txt" ? "text/plain; charset=utf-8" : "text/html; charset=utf-8");
  const cacheControl =
    pathname === "/robots.txt"
      ? "public, max-age=86400"
      : isMeta
        ? "public, max-age=300, s-maxage=600"
        : "public, max-age=60, s-maxage=300, stale-while-revalidate=600";
  await bucket.put(key, bytes, { httpMetadata: { contentType, cacheControl } });
  return key;
}

async function purgeCloudflareZoneUrls(env: RinEnv, urls: readonly string[]): Promise<number> {
  const zoneId = env.CF_ZONE_ID?.trim();
  const apiToken = env.CF_API_TOKEN?.trim();
  if (!zoneId || !apiToken || urls.length === 0) return 0;
  let purged = 0;
  for (let i = 0; i < urls.length; i += 30) {
    const files = urls.slice(i, i + 30);
    try {
      const res = await fetch(`https://api.cloudflare.com/client/v4/zones/${zoneId}/purge_cache`, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ files }),
      });
      if (res.ok) purged += files.length;
    } catch {
      // Best-effort edge purge
    }
  }
  return purged;
}

async function readMirrorManifest(bucket: R2Bucket): Promise<MirrorManifest | null> {
  try {
    const obj = await bucket.get(MANIFEST_KEY);
    if (!obj) return null;
    const parsed = JSON.parse(await obj.text()) as Partial<MirrorManifest>;
    if (!Array.isArray(parsed.keys) || typeof parsed.entryKeys !== "object" || !parsed.entryKeys) {
      return null;
    }
    return {
      epoch: typeof parsed.epoch === "number" ? parsed.epoch : 1,
      keys: parsed.keys.filter((k): k is string => typeof k === "string"),
      entryKeys: parsed.entryKeys as Record<string, string[]>,
    };
  } catch {
    return null;
  }
}

async function writeMirrorManifest(bucket: R2Bucket, manifest: MirrorManifest): Promise<void> {
  await bucket.put(MANIFEST_KEY, JSON.stringify(manifest), {
    httpMetadata: { contentType: "application/json", cacheControl: "no-store" },
  });
}

export function createInitialMirrorJob(): MirrorSyncJobDTO {
  const now = new Date().toISOString();
  return {
    status: "running",
    total: 0,
    completed: 0,
    written: 0,
    deleted: 0,
    purged: 0,
    startedAt: now,
    updatedAt: now,
    finishedAt: null,
    durationMs: null,
  };
}

export async function writeMirrorSyncProgress(
  bucket: R2Bucket,
  job: MirrorSyncJobDTO,
): Promise<void> {
  await bucket.put(PROGRESS_KEY, JSON.stringify(job), {
    httpMetadata: { contentType: "application/json", cacheControl: "no-store" },
  });
}

function buildCorePaths(
  locales: readonly string[],
  defaultLocale: string,
  totalListedPosts: number,
  pageSize: number,
  modules: Record<string, boolean>,
): string[] {
  const paths = new Set<string>(["/sitemap.xml", "/robots.txt"]);
  const totalPages = Math.max(1, Math.ceil(totalListedPosts / Math.max(1, pageSize)));
  for (const loc of locales) {
    const lp = (p: string) => buildLocalizedPath(p, loc as never, defaultLocale as never);
    paths.add(lp("/"));
    for (let p = 2; p <= totalPages; p += 1) paths.add(lp(`/page/${p}`));
    paths.add(lp("/archive"));
    paths.add(lp("/tags"));
    if (modules.moments) paths.add(lp("/moments"));
    if (modules.friends) paths.add(lp("/friends"));
    if (modules.search) paths.add(lp("/search"));
    paths.add(lp("/rss.xml"));
    paths.add(lp("/atom.xml"));
    paths.add(lp("/feed.json"));
  }
  return [...paths];
}

function entryToLocalizedPaths(
  entry: { slug: string; type: "post" | "page" },
  locales: readonly string[],
  defaultLocale: string,
): string[] {
  const base = entry.type === "page" ? `/${entry.slug}` : `/post/${entry.slug}`;
  return locales.map((loc) => buildLocalizedPath(base, loc as never, defaultLocale as never));
}

export async function syncMirrorFull(
  env: RinEnv,
  origin: string,
  options?: { trackProgress?: boolean; startedAt?: string; d1Bookmark?: string },
): Promise<MirrorSyncResult> {
  const t0 = performance.now();
  const mirror = resolveMirrorBucket(env);
  if (!mirror) {
    return {
      ok: true,
      scope: "full",
      written: 0,
      deleted: 0,
      purged: 0,
      durationMs: 0,
      skipped: true,
    };
  }
  const trackProgress = Boolean(options?.trackProgress);
  const startedAt = options?.startedAt ?? new Date().toISOString();
  let total = 0;
  let completed = 0;
  let written = 0;
  try {
    const db = resolveMirrorDb(env.DB, options?.d1Bookmark);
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
    total = paths.size;
    if (trackProgress) {
      await writeMirrorSyncProgress(mirror.bucket, {
        status: "running",
        total,
        completed: 0,
        written: 0,
        deleted: 0,
        purged: 0,
        startedAt,
        updatedAt: new Date().toISOString(),
        finishedAt: null,
        durationMs: null,
      }).catch(() => {});
    }
    const writtenKeys = new Set<string>();
    await runBounded([...paths], async (p) => {
      const key = await renderPathToR2(mirror.bucket, env, origin, p, options?.d1Bookmark);
      completed += 1;
      if (key) {
        writtenKeys.add(key);
        written += 1;
      }
      if (trackProgress && (completed % 6 === 0 || completed === total)) {
        await writeMirrorSyncProgress(mirror.bucket, {
          status: "running",
          total,
          completed,
          written,
          deleted: 0,
          purged: 0,
          startedAt,
          updatedAt: new Date().toISOString(),
          finishedAt: null,
          durationMs: null,
        }).catch(() => {});
      }
    });
    const staleKeys = (prev?.keys ?? []).filter((k) => !writtenKeys.has(k));
    await runBounded(staleKeys, async (k) => {
      await mirror.bucket.delete(k).catch(() => {});
    });
    await writeMirrorManifest(mirror.bucket, {
      epoch: site.cacheEpoch,
      keys: [...writtenKeys],
      entryKeys,
    });
    const purgeUrls = [...writtenKeys, ...staleKeys].map((k) => r2KeyToPublicUrl(origin, k));
    const purged = await purgeCloudflareZoneUrls(env, purgeUrls);
    const durationMs = Math.round(performance.now() - t0);
    if (trackProgress) {
      const now = new Date().toISOString();
      await writeMirrorSyncProgress(mirror.bucket, {
        status: "completed",
        total,
        completed: total,
        written: writtenKeys.size,
        deleted: staleKeys.length,
        purged,
        startedAt,
        updatedAt: now,
        finishedAt: now,
        durationMs,
      }).catch(() => {});
    }
    return {
      ok: true,
      scope: "full",
      written: writtenKeys.size,
      deleted: staleKeys.length,
      purged,
      durationMs,
    };
  } catch (err) {
    if (trackProgress) {
      const now = new Date().toISOString();
      await writeMirrorSyncProgress(mirror.bucket, {
        status: "failed",
        total,
        completed,
        written,
        deleted: 0,
        purged: 0,
        startedAt,
        updatedAt: now,
        finishedAt: now,
        durationMs: Math.round(performance.now() - t0),
        error: err instanceof Error ? err.message : String(err),
      }).catch(() => {});
    }
    throw err;
  }
}

export async function syncMirrorMutation(
  env: RinEnv,
  origin: string,
  hint: MirrorMutationHint,
  options?: { d1Bookmark?: string },
): Promise<MirrorSyncResult> {
  const t0 = performance.now();
  const mirror = resolveMirrorBucket(env);
  if (!mirror || hint.scope === "none") {
    return {
      ok: true,
      scope: hint.scope,
      written: 0,
      deleted: 0,
      purged: 0,
      durationMs: 0,
      skipped: true,
    };
  }
  if (hint.scope === "full") {
    return syncMirrorFull(env, origin, { d1Bookmark: options?.d1Bookmark });
  }
  const manifest = await readMirrorManifest(mirror.bucket);
  if (!manifest) {
    return syncMirrorFull(env, origin, { d1Bookmark: options?.d1Bookmark });
  }

  const db = resolveMirrorDb(env.DB, options?.d1Bookmark);
  const site = await fetchSiteContextFast(db);
  const { enabledLocales, defaultLocale } = site.i18n;
  const lp = (p: string, loc: string) =>
    buildLocalizedPath(p, loc as never, defaultLocale as never);
  const pathsToWrite = new Set<string>();
  const keysToDelete = new Set<string>();
  const keySet = new Set(manifest.keys);

  if (hint.scope === "moments" || hint.scope === "friends") {
    const enabled = Boolean(site.modules[hint.scope]);
    for (const loc of enabledLocales) {
      const p = lp(`/${hint.scope}`, loc);
      if (enabled) pathsToWrite.add(p);
      else keysToDelete.add(publicPathToR2Key(p));
    }
  } else if (hint.scope === "comment") {
    if (!hint.entryId) {
      return syncMirrorFull(env, origin, { d1Bookmark: options?.d1Bookmark });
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
    const prevEntryKeys = entryIdStr ? (manifest.entryKeys[entryIdStr] ?? []) : [];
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
      return syncMirrorFull(env, origin, { d1Bookmark: options?.d1Bookmark });
    }
    const newEntryPaths = entry ? entryToLocalizedPaths(entry, enabledLocales, defaultLocale) : [];
    const newEntryKeys = newEntryPaths.map(publicPathToR2Key);
    for (const oldKey of prevEntryKeys) {
      if (!newEntryKeys.includes(oldKey)) keysToDelete.add(oldKey);
    }
    if (entryIdStr) {
      if (newEntryKeys.length > 0) manifest.entryKeys[entryIdStr] = newEntryKeys;
      else delete manifest.entryKeys[entryIdStr];
    }
    const listedPosts = Number((countRow?.results?.[0] as { cnt?: number } | undefined)?.cnt ?? 0);
    for (const p of newEntryPaths) pathsToWrite.add(p);
    for (const p of buildCorePaths(
      enabledLocales,
      defaultLocale,
      listedPosts,
      site.pageSize,
      site.modules,
    )) {
      if (!p.endsWith("/moments") && !p.endsWith("/friends") && !p.endsWith("/search"))
        pathsToWrite.add(p);
    }
    for (const row of (entryTagsRes?.results ?? []) as Array<{ slug: string }>) {
      for (const loc of enabledLocales) pathsToWrite.add(lp(`/tags/${row.slug}`, loc));
    }
    if (!entry) {
      for (const loc of enabledLocales) pathsToWrite.add(lp("/tags", loc));
    }
  }

  const writtenKeys: string[] = [];
  await runBounded([...pathsToWrite], async (p) => {
    const key = await renderPathToR2(mirror.bucket, env, origin, p, options?.d1Bookmark);
    if (key) {
      writtenKeys.push(key);
      keySet.add(key);
    }
  });
  await runBounded([...keysToDelete], async (k) => {
    await mirror.bucket.delete(k).catch(() => {});
    keySet.delete(k);
  });
  manifest.epoch = site.cacheEpoch;
  manifest.keys = [...keySet];
  await writeMirrorManifest(mirror.bucket, manifest);
  const purgeUrls = [...writtenKeys, ...keysToDelete].map((k) => r2KeyToPublicUrl(origin, k));
  const purged = await purgeCloudflareZoneUrls(env, purgeUrls);
  return {
    ok: true,
    scope: hint.scope,
    written: writtenKeys.length,
    deleted: keysToDelete.size,
    purged,
    durationMs: Math.round(performance.now() - t0),
  };
}
