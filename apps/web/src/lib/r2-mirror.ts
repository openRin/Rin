import {
  buildR2CacheControl,
  DEFAULT_R2_CACHE_CONFIG,
  type MirrorSyncJobDTO,
  normalizeR2CacheConfig,
  type R2CacheConfig,
} from "@openrin/contracts";
import { readSetting, SETTING_KEYS } from "@openrin/core";
import { fetchSiteContextFast } from "@openrin/core/fast-reader";
import { buildLocalizedPath } from "@openrin/i18n/routing";
import { type RinEnv, resolveMirrorBucket, resolveTaskQueue } from "@openrin/server";
import { handleMetaRequest } from "../handlers/meta.ts";
import { handleSsrRequest } from "../ssr/render-page.tsx";
import { injectFaviconIntoAdminHtml } from "./admin-html.ts";

const MANIFEST_KEY = "_rin_mirror_manifest.json";
const PROGRESS_KEY = "_rin_mirror_progress.json";
export const MIRROR_DIRTY_KEY = "_rin_mirror_dirty.json";
const JOB_PLAN_PREFIX = "_rin_mirror_job_";
const MIRROR_BATCH_SIZE = 6;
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

export interface MirrorDirtyMarker {
  dirty: true;
  updatedAt: string;
  reason?: string;
}

export async function markMirrorDirty(bucket: R2Bucket, reason?: string): Promise<void> {
  const payload: MirrorDirtyMarker = {
    dirty: true,
    updatedAt: new Date().toISOString(),
    ...(reason ? { reason } : {}),
  };
  await bucket.put(MIRROR_DIRTY_KEY, JSON.stringify(payload), {
    httpMetadata: { contentType: "application/json", cacheControl: "no-store" },
  });
}

export async function clearMirrorDirty(bucket: R2Bucket, startedAt?: string): Promise<void> {
  try {
    if (startedAt) {
      const startedMs = Date.parse(startedAt);
      if (Number.isFinite(startedMs)) {
        const existing = await bucket.get(MIRROR_DIRTY_KEY).catch(() => null);
        if (existing) {
          try {
            const parsed = JSON.parse(await existing.text()) as { updatedAt?: unknown };
            const dirtyMs =
              typeof parsed.updatedAt === "string" ? Date.parse(parsed.updatedAt) : Number.NaN;
            if (Number.isFinite(dirtyMs) && dirtyMs > startedMs) {
              return;
            }
          } catch {
            // Malformed marker can be cleared safely
          }
        }
      }
    }
    await bucket.delete(MIRROR_DIRTY_KEY);
  } catch {
    // Ignore cleanup errors
  }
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

export function r2KeyToPurgeUrls(origin: string, key: string): string[] {
  const base = origin.replace(/\/+$/, "");
  if (key === "index.html") return [`${base}/`, `${base}/index.html`];
  if (key.endsWith("/index.html")) {
    const clean = key.slice(0, -"/index.html".length);
    return [`${base}/${clean}`, `${base}/${clean}/`, `${base}/${key}`];
  }
  return [`${base}/${key}`];
}

function collectPurgeUrls(origin: string, keys: readonly string[]): string[] {
  const urls = new Set<string>();
  for (const key of keys) {
    for (const url of r2KeyToPurgeUrls(origin, key)) {
      urls.add(url);
    }
  }
  return [...urls];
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
    pathname.startsWith("/api/v1/admin/migrations") ||
    pathname.startsWith("/api/v1/admin/notifications") ||
    pathname.startsWith("/api/v1/plugins/db-migrator")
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

async function readMirrorR2CacheConfig(db: D1Database): Promise<R2CacheConfig> {
  try {
    const raw = await readSetting<unknown>(db, SETTING_KEYS.R2_CACHE_CONFIG, null);
    return raw ? normalizeR2CacheConfig(raw) : DEFAULT_R2_CACHE_CONFIG;
  } catch {
    return DEFAULT_R2_CACHE_CONFIG;
  }
}

async function syncMirrorAdminFavicon(
  bucket: R2Bucket,
  env: RinEnv,
  origin: string,
  siteFavicon: string,
): Promise<string[]> {
  if (!siteFavicon.trim()) return [];
  try {
    let rawHtml = "";
    if (env.ASSETS) {
      const assetRes = await env.ASSETS.fetch(
        new Request(`${origin.replace(/\/+$/, "")}/admin/index.html`, { method: "GET" }),
      );
      if (assetRes.ok) {
        rawHtml = await assetRes.text();
      }
    }
    if (!rawHtml) {
      const obj = await bucket.get("admin/index.html");
      if (obj) rawHtml = await obj.text();
    }
    if (!rawHtml) return [];
    const updatedHtml = injectFaviconIntoAdminHtml(rawHtml, siteFavicon);
    if (updatedHtml === rawHtml) return [];
    await bucket.put("admin/index.html", updatedHtml, {
      httpMetadata: {
        contentType: "text/html; charset=utf-8",
        cacheControl: "no-cache, must-revalidate",
      },
    });
    const base = origin.replace(/\/+$/, "");
    return [`${base}/admin/`, `${base}/admin/index.html`];
  } catch {
    return [];
  }
}

async function renderPathToR2(
  bucket: R2Bucket,
  env: RinEnv,
  origin: string,
  pathname: string,
  d1Bookmark?: string,
  r2Cache?: R2CacheConfig,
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
  const cfg = r2Cache ?? DEFAULT_R2_CACHE_CONFIG;
  const cacheControl =
    pathname === "/robots.txt"
      ? "public, max-age=86400"
      : isMeta
        ? buildR2CacheControl(cfg.feeds, "public, max-age=300, s-maxage=600")
        : buildR2CacheControl(cfg.html, "no-cache");
  await bucket.put(key, bytes, { httpMetadata: { contentType, cacheControl } });
  return key;
}

async function renderBatchToR2(
  bucket: R2Bucket,
  env: RinEnv,
  origin: string,
  paths: readonly string[],
  d1Bookmark?: string,
  r2Cache?: R2CacheConfig,
): Promise<string[]> {
  const resolvedCache =
    r2Cache ?? (await readMirrorR2CacheConfig(resolveMirrorDb(env.DB, d1Bookmark)));
  const keys = await Promise.all(
    paths.map((p) => renderPathToR2(bucket, env, origin, p, d1Bookmark, resolvedCache)),
  );
  return keys.filter((k): k is string => Boolean(k));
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

interface MirrorJobPlan {
  jobId: string;
  scope: string;
  startedAt: string;
  epoch: number;
  pathsToWrite: string[];
  keysToDelete: string[];
  writtenKeys: string[];
  baseKeys: string[];
  entryKeys: Record<string, string[]>;
}

async function prepareMirrorPlan(
  env: RinEnv,
  hint: MirrorMutationHint,
  d1Bookmark?: string,
): Promise<{
  scope: string;
  epoch: number;
  pathsToWrite: string[];
  keysToDelete: string[];
  baseKeys: string[];
  entryKeys: Record<string, string[]>;
} | null> {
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
    // Prioritize default-locale homepage, edited entry, archive, and other homepages first.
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

export async function dispatchMirrorSyncChunked(
  env: RinEnv,
  origin: string,
  hint: MirrorMutationHint,
  options?: { trackProgress?: boolean; startedAt?: string; d1Bookmark?: string },
): Promise<{ queued: boolean; written: number }> {
  const mirror = resolveMirrorBucket(env);
  const plan = await prepareMirrorPlan(env, hint, options?.d1Bookmark);
  if (!mirror || !plan) {
    return { queued: false, written: 0 };
  }
  const startedAt = options?.startedAt ?? new Date().toISOString();
  const trackProgress = Boolean(options?.trackProgress);

  if (plan.pathsToWrite.length <= MIRROR_BATCH_SIZE) {
    const writtenKeys = await renderBatchToR2(
      mirror.bucket,
      env,
      origin,
      plan.pathsToWrite,
      options?.d1Bookmark,
    );
    for (let i = 0; i < plan.keysToDelete.length; i += 20) {
      await Promise.all(
        plan.keysToDelete.slice(i, i + 20).map((k) => mirror.bucket.delete(k).catch(() => {})),
      );
    }
    const finalKeys = [...new Set([...plan.baseKeys, ...writtenKeys])];
    await writeMirrorManifest(mirror.bucket, {
      epoch: plan.epoch,
      keys: finalKeys,
      entryKeys: plan.entryKeys,
    });
    if (plan.scope === "full") {
      await clearMirrorDirty(mirror.bucket, startedAt);
    }
    const purgeUrls = collectPurgeUrls(origin, [...writtenKeys, ...plan.keysToDelete]);
    const purged = await purgeCloudflareZoneUrls(env, purgeUrls);
    if (trackProgress) {
      const now = new Date().toISOString();
      await writeMirrorSyncProgress(mirror.bucket, {
        status: "completed",
        total: plan.pathsToWrite.length,
        completed: plan.pathsToWrite.length,
        written: writtenKeys.length,
        deleted: plan.keysToDelete.length,
        purged,
        startedAt,
        updatedAt: now,
        finishedAt: now,
        durationMs: Math.max(0, Date.now() - Date.parse(startedAt)),
      }).catch(() => {});
    }
    return { queued: false, written: writtenKeys.length };
  }

  const queue = resolveTaskQueue(env);
  if (!queue) {
    throw new Error("TASK_QUEUE is required for chunked mirror sync");
  }

  const shouldRenderFirstBatchNow = !trackProgress && plan.scope !== "full";
  const initialWritten = shouldRenderFirstBatchNow
    ? await renderBatchToR2(
        mirror.bucket,
        env,
        origin,
        plan.pathsToWrite.slice(0, MIRROR_BATCH_SIZE),
        options?.d1Bookmark,
      )
    : [];
  if (initialWritten.length > 0) {
    await purgeCloudflareZoneUrls(env, collectPurgeUrls(origin, initialWritten)).catch(() => 0);
  }
  const initialOffset = shouldRenderFirstBatchNow ? MIRROR_BATCH_SIZE : 0;

  const jobId = crypto.randomUUID();
  const jobPlan: MirrorJobPlan = {
    jobId,
    scope: plan.scope,
    startedAt,
    epoch: plan.epoch,
    pathsToWrite: plan.pathsToWrite,
    keysToDelete: plan.keysToDelete,
    writtenKeys: initialWritten,
    baseKeys: plan.baseKeys,
    entryKeys: plan.entryKeys,
  };
  await mirror.bucket.put(`${JOB_PLAN_PREFIX}${jobId}.json`, JSON.stringify(jobPlan), {
    httpMetadata: { contentType: "application/json", cacheControl: "no-store" },
  });
  if (trackProgress) {
    await writeMirrorSyncProgress(mirror.bucket, {
      status: "running",
      total: plan.pathsToWrite.length,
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
  await queue.binding.send({
    type: "mirror:render-batch",
    data: {
      jobId,
      origin,
      offset: initialOffset,
      d1Bookmark: options?.d1Bookmark,
      trackProgress,
    },
  });
  return { queued: true, written: initialWritten.length };
}

export async function processMirrorRenderBatch(
  env: RinEnv,
  data: {
    jobId: string;
    origin: string;
    offset: number;
    d1Bookmark?: string;
    trackProgress?: boolean;
  },
): Promise<void> {
  const mirror = resolveMirrorBucket(env);
  const queue = resolveTaskQueue(env);
  if (!mirror || !queue) return;

  const planKey = `${JOB_PLAN_PREFIX}${data.jobId}.json`;
  const obj = await mirror.bucket.get(planKey);
  if (!obj) return;
  const plan = JSON.parse(await obj.text()) as MirrorJobPlan;

  const offset = Math.max(0, data.offset);
  const batchPaths = plan.pathsToWrite.slice(offset, offset + MIRROR_BATCH_SIZE);
  const batchWritten = await renderBatchToR2(
    mirror.bucket,
    env,
    data.origin,
    batchPaths,
    data.d1Bookmark,
  );
  plan.writtenKeys.push(...batchWritten);

  await mirror.bucket.put(planKey, JSON.stringify(plan), {
    httpMetadata: { contentType: "application/json", cacheControl: "no-store" },
  });

  const nextOffset = offset + batchPaths.length;
  if (data.trackProgress) {
    await writeMirrorSyncProgress(mirror.bucket, {
      status: "running",
      total: plan.pathsToWrite.length,
      completed: Math.min(nextOffset, plan.pathsToWrite.length),
      written: plan.writtenKeys.length,
      deleted: 0,
      purged: 0,
      startedAt: plan.startedAt,
      updatedAt: new Date().toISOString(),
      finishedAt: null,
      durationMs: null,
    }).catch(() => {});
  }

  if (nextOffset < plan.pathsToWrite.length) {
    await queue.binding.send({
      type: "mirror:render-batch",
      data: {
        jobId: data.jobId,
        origin: data.origin,
        offset: nextOffset,
        d1Bookmark: data.d1Bookmark,
        trackProgress: data.trackProgress,
      },
    });
  } else {
    await queue.binding.send({
      type: "mirror:finalize",
      data: {
        jobId: data.jobId,
        origin: data.origin,
        trackProgress: data.trackProgress,
      },
    });
  }
}

export async function processMirrorFinalize(
  env: RinEnv,
  data: { jobId: string; origin: string; trackProgress?: boolean },
): Promise<void> {
  const mirror = resolveMirrorBucket(env);
  if (!mirror) return;

  const planKey = `${JOB_PLAN_PREFIX}${data.jobId}.json`;
  const obj = await mirror.bucket.get(planKey);
  if (!obj) return;
  const plan = JSON.parse(await obj.text()) as MirrorJobPlan;

  for (let i = 0; i < plan.keysToDelete.length; i += 20) {
    await Promise.all(
      plan.keysToDelete.slice(i, i + 20).map((k) => mirror.bucket.delete(k).catch(() => {})),
    );
  }

  const finalKeys = [...new Set([...plan.baseKeys, ...plan.writtenKeys])];
  await writeMirrorManifest(mirror.bucket, {
    epoch: plan.epoch,
    keys: finalKeys,
    entryKeys: plan.entryKeys,
  });
  if (plan.scope === "full") {
    await clearMirrorDirty(mirror.bucket, plan.startedAt);
  }

  const purgeUrls = collectPurgeUrls(data.origin, [...plan.writtenKeys, ...plan.keysToDelete]);
  const purged = await purgeCloudflareZoneUrls(env, purgeUrls);
  await mirror.bucket.delete(planKey).catch(() => {});

  if (data.trackProgress) {
    const now = new Date().toISOString();
    await writeMirrorSyncProgress(mirror.bucket, {
      status: "completed",
      total: plan.pathsToWrite.length,
      completed: plan.pathsToWrite.length,
      written: plan.writtenKeys.length,
      deleted: plan.keysToDelete.length,
      purged,
      startedAt: plan.startedAt,
      updatedAt: now,
      finishedAt: now,
      durationMs: Math.max(0, Date.now() - Date.parse(plan.startedAt)),
    }).catch(() => {});
  }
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
    const [site, r2Cache] = await Promise.all([
      fetchSiteContextFast(db),
      readMirrorR2CacheConfig(db),
    ]);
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
      const key = await renderPathToR2(mirror.bucket, env, origin, p, options?.d1Bookmark, r2Cache);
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
    await clearMirrorDirty(mirror.bucket, startedAt);
    const adminPurgeUrls = await syncMirrorAdminFavicon(
      mirror.bucket,
      env,
      origin,
      site.siteFavicon ?? "",
    );
    const purgeUrls = [
      ...collectPurgeUrls(origin, [...writtenKeys, ...staleKeys]),
      ...adminPurgeUrls,
    ];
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
    // Prioritize default-locale homepage, edited entry, archive, and other homepages first.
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
  const purgeUrls = collectPurgeUrls(origin, [...writtenKeys, ...keysToDelete]);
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
