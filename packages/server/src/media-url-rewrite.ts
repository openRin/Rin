import { isMissingTableError, prepareCacheEpochBumpStatement, SETTING_KEYS } from "@openrin/core";
import { resolveTaskQueue } from "./cf-bindings.ts";
import type { RinEnv } from "./env.ts";
import { AppError } from "./errors.ts";
import {
  extractLegacyHostFromAssetUrl,
  normalizeRewriteHosts,
  rewriteJsonValueMediaUrls,
  rewriteMediaUrlsInText,
  rewriteSingleMediaUrl,
} from "./media-url-rewrite-utils.ts";
import { invalidateMetaSettingCaches } from "./routes/meta.ts";
import { DEFAULT_STORAGE_S3, type StoredStorageConfig } from "./settings-store.ts";
import { buildPublicBlobUrl, normalizeHttpUrl } from "./storage.ts";
import { enqueueTask } from "./task-queue.ts";
import { safeJsonParse } from "./utils.ts";

export {
  extractLegacyHostFromAssetUrl,
  rewriteJsonValueMediaUrls,
  rewriteMediaUrlsInText,
  rewriteSingleMediaUrl,
} from "./media-url-rewrite-utils.ts";

export const MEDIA_URL_REWRITE_TASK = "media:rewrite-urls";
const JOB_SETTINGS_KEY = "media.url_rewrite_job";

export type MediaUrlRewriteStage =
  "assets" | "variants" | "light" | "moments" | "comments" | "entries";

export interface MediaUrlRewriteJobState {
  status: "idle" | "running" | "completed" | "failed";
  stage: MediaUrlRewriteStage | null;
  targetHost: string;
  updatedCount: number;
  startedAt: string | null;
  updatedAt: string | null;
  finishedAt: string | null;
  error: string | null;
}

export interface MediaUrlRewriteTaskData {
  stage?: MediaUrlRewriteStage;
  offset?: number;
  targetHost?: string;
  oldHosts?: string[];
  siteOrigin?: string;
  updatedCount?: number;
  startedAt?: string;
}

const DEFAULT_JOB_STATE: MediaUrlRewriteJobState = {
  status: "idle",
  stage: null,
  targetHost: "",
  updatedCount: 0,
  startedAt: null,
  updatedAt: null,
  finishedAt: null,
  error: null,
};

export async function readMediaUrlRewriteJob(db: D1Database): Promise<MediaUrlRewriteJobState> {
  const row = await db
    .prepare("SELECT value_json FROM site_settings WHERE key = ?")
    .bind(JOB_SETTINGS_KEY)
    .first<{ value_json: string }>();
  if (!row) return { ...DEFAULT_JOB_STATE };
  const parsed = safeJsonParse<Partial<MediaUrlRewriteJobState>>(row.value_json, {});
  return {
    ...DEFAULT_JOB_STATE,
    ...parsed,
    updatedCount: Number.isFinite(Number(parsed.updatedCount)) ? Number(parsed.updatedCount) : 0,
  };
}

export function isMediaUrlRewriteJobActive(job: MediaUrlRewriteJobState): boolean {
  if (job.status !== "running") return false;
  const ts = job.updatedAt ? Date.parse(job.updatedAt) : Number.NaN;
  if (!Number.isFinite(ts)) return false;
  return Date.now() - ts < 10 * 60_000;
}

async function writeJobState(db: D1Database, state: MediaUrlRewriteJobState): Promise<void> {
  const nowIso = new Date().toISOString();
  await db
    .prepare(
      "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 0, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
    )
    .bind(JOB_SETTINGS_KEY, JSON.stringify(state), nowIso)
    .run();
}

async function flushStatements(db: D1Database, stmts: D1PreparedStatement[]): Promise<void> {
  for (let i = 0; i < stmts.length; i += 50) {
    const slice = stmts.slice(i, i + 50);
    if (slice.length === 1) await slice[0]!.run();
    else await db.batch(slice);
  }
}

export async function startMediaUrlRewriteJob(
  db: D1Database,
  env: RinEnv,
  opts: {
    targetHost: string;
    oldHosts?: readonly string[];
    siteOrigin?: string;
    requireQueue?: boolean;
  },
): Promise<{ queued: boolean; job: MediaUrlRewriteJobState | null }> {
  const queue = resolveTaskQueue(env);
  if (!queue) {
    if (opts.requireQueue) {
      throw new AppError("INTERNAL_ERROR", 503, "queue.notConfigured");
    }
    return { queued: false, job: null };
  }

  const targetHost = normalizeHttpUrl(opts.targetHost);
  const oldHosts = normalizeRewriteHosts(opts.oldHosts ?? [], targetHost);
  const siteOrigin = normalizeHttpUrl(opts.siteOrigin ?? env.SITE_ORIGIN ?? "");
  const nowIso = new Date().toISOString();

  const job: MediaUrlRewriteJobState = {
    status: "running",
    stage: "assets",
    targetHost,
    updatedCount: 0,
    startedAt: nowIso,
    updatedAt: nowIso,
    finishedAt: null,
    error: null,
  };
  await writeJobState(db, job);

  await enqueueTask(env, {
    type: MEDIA_URL_REWRITE_TASK,
    data: {
      stage: "assets",
      offset: 0,
      targetHost,
      oldHosts,
      siteOrigin,
      updatedCount: 0,
      startedAt: nowIso,
    } satisfies MediaUrlRewriteTaskData,
  });

  return { queued: true, job };
}

async function runAssetsOrVariantsStage(
  db: D1Database,
  table: "media_assets" | "media_variants",
  offset: number,
  targetHost: string,
  oldHostsSet: Set<string>,
): Promise<{ hasMore: boolean; updated: number }> {
  const limit = 80;
  let rows: Array<{ id: number; key: string; url: string }> = [];
  try {
    const res = await db
      .prepare(`SELECT id, key, url FROM ${table} ORDER BY id ASC LIMIT ? OFFSET ?`)
      .bind(limit, offset)
      .all<{ id: number; key: string; url: string }>();
    rows = res.results ?? [];
  } catch (err) {
    if (isMissingTableError(err)) return { hasMore: false, updated: 0 };
    throw err;
  }

  const stmts: D1PreparedStatement[] = [];
  for (const row of rows) {
    const discovered = extractLegacyHostFromAssetUrl(row.url, row.key, targetHost);
    if (discovered) oldHostsSet.add(discovered);
    const nextUrl = buildPublicBlobUrl({ s3AccessHost: targetHost }, row.key);
    if (nextUrl !== row.url) {
      stmts.push(db.prepare(`UPDATE ${table} SET url = ? WHERE id = ?`).bind(nextUrl, row.id));
    }
  }
  await flushStatements(db, stmts);
  return { hasMore: rows.length === limit, updated: stmts.length };
}

async function runLightStage(
  db: D1Database,
  opts: { targetHost: string; oldHosts: string[]; siteOrigin: string },
): Promise<number> {
  const stmts: D1PreparedStatement[] = [];
  const nowIso = new Date().toISOString();

  try {
    const friendsRes = await db
      .prepare("SELECT id, avatar_url FROM friends WHERE avatar_url != ''")
      .all<{ id: number; avatar_url: string }>();
    for (const f of friendsRes.results ?? []) {
      const next = rewriteSingleMediaUrl(f.avatar_url, opts);
      if (next !== f.avatar_url) {
        stmts.push(
          db
            .prepare("UPDATE friends SET avatar_url = ?, updated_at = ? WHERE id = ?")
            .bind(next, nowIso, f.id),
        );
      }
    }
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
  }

  const usersRes = await db
    .prepare("SELECT id, avatar_url FROM users WHERE avatar_url IS NOT NULL AND avatar_url != ''")
    .all<{ id: number; avatar_url: string }>();
  for (const u of usersRes.results ?? []) {
    const next = rewriteSingleMediaUrl(u.avatar_url, opts);
    if (next !== u.avatar_url) {
      stmts.push(
        db
          .prepare("UPDATE users SET avatar_url = ?, updated_at = ? WHERE id = ?")
          .bind(next, nowIso, u.id),
      );
    }
  }

  const settingsRes = await db
    .prepare(
      "SELECT key, value_json FROM site_settings WHERE key IN ('site.avatar', 'site.favicon', 'site.footer', 'friends.notice')",
    )
    .all<{ key: string; value_json: string }>();
  for (const row of settingsRes.results ?? []) {
    const mode = row.key === "site.avatar" || row.key === "site.favicon" ? "single" : "text";
    const parsed = safeJsonParse<unknown>(row.value_json, undefined);
    if (parsed === undefined) continue;
    const updated = rewriteJsonValueMediaUrls(parsed, opts, mode);
    if (updated !== parsed) {
      stmts.push(
        db
          .prepare("UPDATE site_settings SET value_json = ?, updated_at = ? WHERE key = ?")
          .bind(JSON.stringify(updated), nowIso, row.key),
      );
    }
  }

  await flushStatements(db, stmts);
  return stmts.length;
}

async function runMomentsStage(
  db: D1Database,
  offset: number,
  opts: { targetHost: string; oldHosts: string[]; siteOrigin: string },
): Promise<{ hasMore: boolean; updated: number }> {
  const limit = 25;
  let rows: Array<{
    id: number;
    content_md: string;
    rendered_html: string;
    media_json: string;
    translations_json: string;
  }> = [];
  try {
    const res = await db
      .prepare(
        "SELECT id, content_md, rendered_html, media_json, translations_json FROM moments ORDER BY id ASC LIMIT ? OFFSET ?",
      )
      .bind(limit, offset)
      .all<{
        id: number;
        content_md: string;
        rendered_html: string;
        media_json: string;
        translations_json: string;
      }>();
    rows = res.results ?? [];
  } catch (err) {
    if (isMissingTableError(err)) return { hasMore: false, updated: 0 };
    throw err;
  }

  const stmts: D1PreparedStatement[] = [];
  const nowIso = new Date().toISOString();
  for (const m of rows) {
    const nextMd = rewriteMediaUrlsInText(m.content_md, opts);
    const nextHtml = rewriteMediaUrlsInText(m.rendered_html, opts);
    const parsedMedia = safeJsonParse<unknown>(m.media_json, []);
    const nextMediaVal = rewriteJsonValueMediaUrls(parsedMedia, opts, "single");
    const nextMediaJson =
      nextMediaVal === parsedMedia ? m.media_json : JSON.stringify(nextMediaVal);
    const parsedTr = safeJsonParse<unknown>(m.translations_json, {});
    const nextTrVal = rewriteJsonValueMediaUrls(parsedTr, opts, "text");
    const nextTrJson = nextTrVal === parsedTr ? m.translations_json : JSON.stringify(nextTrVal);

    if (
      nextMd !== m.content_md ||
      nextHtml !== m.rendered_html ||
      nextMediaJson !== m.media_json ||
      nextTrJson !== m.translations_json
    ) {
      stmts.push(
        db
          .prepare(
            "UPDATE moments SET content_md = ?, rendered_html = ?, media_json = ?, translations_json = ?, updated_at = ? WHERE id = ?",
          )
          .bind(nextMd, nextHtml, nextMediaJson, nextTrJson, nowIso, m.id),
      );
    }
  }
  await flushStatements(db, stmts);
  return { hasMore: rows.length === limit, updated: stmts.length };
}

async function runCommentsStage(
  db: D1Database,
  offset: number,
  opts: { targetHost: string; oldHosts: string[]; siteOrigin: string },
): Promise<{ hasMore: boolean; updated: number }> {
  const limit = 40;
  let rows: Array<{ id: number; content: string }> = [];
  try {
    const res = await db
      .prepare("SELECT id, content FROM comments ORDER BY id ASC LIMIT ? OFFSET ?")
      .bind(limit, offset)
      .all<{ id: number; content: string }>();
    rows = res.results ?? [];
  } catch (err) {
    if (isMissingTableError(err)) return { hasMore: false, updated: 0 };
    throw err;
  }

  const stmts: D1PreparedStatement[] = [];
  for (const c of rows) {
    const next = rewriteMediaUrlsInText(c.content, opts);
    if (next !== c.content) {
      stmts.push(db.prepare("UPDATE comments SET content = ? WHERE id = ?").bind(next, c.id));
    }
  }
  await flushStatements(db, stmts);
  return { hasMore: rows.length === limit, updated: stmts.length };
}

async function runEntriesStage(
  db: D1Database,
  offset: number,
  opts: { targetHost: string; oldHosts: string[]; siteOrigin: string },
): Promise<{ hasMore: boolean; updated: number }> {
  const limit = 15;
  const entriesRes = await db
    .prepare("SELECT id, cover_image FROM entries ORDER BY id ASC LIMIT ? OFFSET ?")
    .bind(limit, offset)
    .all<{ id: number; cover_image: string | null }>();
  const entries = entriesRes.results ?? [];
  if (entries.length === 0) return { hasMore: false, updated: 0 };

  const stmts: D1PreparedStatement[] = [];
  const nowIso = new Date().toISOString();
  for (const entry of entries) {
    if (entry.cover_image) {
      const nextCover = rewriteSingleMediaUrl(entry.cover_image, opts);
      if (nextCover !== entry.cover_image) {
        stmts.push(
          db
            .prepare("UPDATE entries SET cover_image = ?, updated_at = ? WHERE id = ?")
            .bind(nextCover, nowIso, entry.id),
        );
      }
    }
  }

  const entryIds = entries.map((e) => e.id);
  const placeholders = entryIds.map(() => "?").join(", ");
  const trRes = await db
    .prepare(
      `SELECT id, content_md, rendered_html FROM entry_translations WHERE entry_id IN (${placeholders})`,
    )
    .bind(...entryIds)
    .all<{ id: number; content_md: string; rendered_html: string }>();

  for (const tr of trRes.results ?? []) {
    const nextMd = rewriteMediaUrlsInText(tr.content_md, opts);
    const nextHtml = rewriteMediaUrlsInText(tr.rendered_html, opts);
    if (nextMd !== tr.content_md || nextHtml !== tr.rendered_html) {
      stmts.push(
        db
          .prepare(
            "UPDATE entry_translations SET content_md = ?, rendered_html = ?, updated_at = ? WHERE id = ?",
          )
          .bind(nextMd, nextHtml, nowIso, tr.id),
      );
    }
  }

  await flushStatements(db, stmts);
  return { hasMore: entries.length === limit, updated: stmts.length };
}

export async function runMediaUrlRewriteChunk(
  db: D1Database,
  env: RinEnv,
  data: MediaUrlRewriteTaskData,
  opts?: { isFinalAttempt?: boolean },
): Promise<{ done: boolean; updatedCount: number }> {
  const stage: MediaUrlRewriteStage = data.stage ?? "assets";
  const offset = Math.max(0, Math.floor(Number(data.offset ?? 0)));
  let targetHost = normalizeHttpUrl(data.targetHost ?? "");
  if (data.targetHost === undefined) {
    const row = await db
      .prepare("SELECT value_json FROM site_settings WHERE key = ?")
      .bind(SETTING_KEYS.STORAGE_S3)
      .first<{ value_json: string }>();
    const cfg = safeJsonParse<StoredStorageConfig>(row?.value_json, DEFAULT_STORAGE_S3);
    targetHost = normalizeHttpUrl(cfg.s3AccessHost ?? "");
  }
  const siteOrigin = normalizeHttpUrl(data.siteOrigin ?? env.SITE_ORIGIN ?? "");
  const oldHostsSet = new Set(normalizeRewriteHosts(data.oldHosts ?? [], targetHost));
  const startedAt = data.startedAt ?? new Date().toISOString();
  let updatedCount = Number.isFinite(Number(data.updatedCount)) ? Number(data.updatedCount) : 0;

  try {
    let nextStage: MediaUrlRewriteStage | null = null;
    let nextOffset = 0;

    if (stage === "assets") {
      const res = await runAssetsOrVariantsStage(
        db,
        "media_assets",
        offset,
        targetHost,
        oldHostsSet,
      );
      updatedCount += res.updated;
      nextStage = res.hasMore ? "assets" : "variants";
      nextOffset = res.hasMore ? offset + 80 : 0;
    } else if (stage === "variants") {
      const res = await runAssetsOrVariantsStage(
        db,
        "media_variants",
        offset,
        targetHost,
        oldHostsSet,
      );
      updatedCount += res.updated;
      nextStage = res.hasMore ? "variants" : "light";
      nextOffset = res.hasMore ? offset + 80 : 0;
    } else if (stage === "light") {
      const updated = await runLightStage(db, {
        targetHost,
        oldHosts: [...oldHostsSet],
        siteOrigin,
      });
      updatedCount += updated;
      nextStage = "moments";
      nextOffset = 0;
    } else if (stage === "moments") {
      const res = await runMomentsStage(db, offset, {
        targetHost,
        oldHosts: [...oldHostsSet],
        siteOrigin,
      });
      updatedCount += res.updated;
      nextStage = res.hasMore ? "moments" : "comments";
      nextOffset = res.hasMore ? offset + 25 : 0;
    } else if (stage === "comments") {
      const res = await runCommentsStage(db, offset, {
        targetHost,
        oldHosts: [...oldHostsSet],
        siteOrigin,
      });
      updatedCount += res.updated;
      nextStage = res.hasMore ? "comments" : "entries";
      nextOffset = res.hasMore ? offset + 40 : 0;
    } else {
      const res = await runEntriesStage(db, offset, {
        targetHost,
        oldHosts: [...oldHostsSet],
        siteOrigin,
      });
      updatedCount += res.updated;
      if (res.hasMore) {
        nextStage = "entries";
        nextOffset = offset + 15;
      }
    }

    const nowIso = new Date().toISOString();
    if (nextStage) {
      await writeJobState(db, {
        status: "running",
        stage: nextStage,
        targetHost,
        updatedCount,
        startedAt,
        updatedAt: nowIso,
        finishedAt: null,
        error: null,
      });
      await enqueueTask(env, {
        type: MEDIA_URL_REWRITE_TASK,
        data: {
          stage: nextStage,
          offset: nextOffset,
          targetHost,
          oldHosts: [...oldHostsSet],
          siteOrigin,
          updatedCount,
          startedAt,
        } satisfies MediaUrlRewriteTaskData,
      });
      return { done: false, updatedCount };
    }

    await writeJobState(db, {
      status: "completed",
      stage: "entries",
      targetHost,
      updatedCount,
      startedAt,
      updatedAt: nowIso,
      finishedAt: nowIso,
      error: null,
    });
    if (updatedCount > 0) {
      await prepareCacheEpochBumpStatement(db, nowIso).run();
      invalidateMetaSettingCaches(db);
    }
    return { done: true, updatedCount };
  } catch (err) {
    if (opts?.isFinalAttempt) {
      const nowIso = new Date().toISOString();
      await writeJobState(db, {
        status: "failed",
        stage,
        targetHost,
        updatedCount,
        startedAt,
        updatedAt: nowIso,
        finishedAt: nowIso,
        error: err instanceof Error ? err.message : String(err),
      }).catch(() => {});
    }
    throw err;
  }
}
