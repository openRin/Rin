import type { RinD1Database } from "@openrin/contracts";
import { isMissingTableError } from "@openrin/core";
import { buildPublicBlobUrl } from "@openrin/server/storage";
import { safeJsonParse } from "@openrin/server/utils";
import {
  collectMediaRewriteContributors,
  MEDIA_REWRITE_HELPERS,
  type MediaEventEmitter,
} from "./media-hooks.ts";
import { SETTING_KEY_TO_KIND } from "./media-live-refs.ts";
import { flushStatements } from "./media-url-rewrite-job.ts";
import {
  extractLegacyHostFromAssetUrl,
  type MediaUrlRewriteOptions,
  rewriteJsonValueMediaUrls,
  rewriteSingleMediaUrl,
} from "./media-url-rewrite-utils.ts";

async function queryAllOrEmpty<T>(run: () => Promise<D1Result<T>>): Promise<T[] | null> {
  try {
    return (await run()).results ?? [];
  } catch (err) {
    if (isMissingTableError(err)) return null;
    throw err;
  }
}

export async function runAssetsOrVariantsStage(
  db: D1Database,
  table: "media_assets" | "media_variants",
  offset: number,
  targetHost: string,
  oldHostsSet: Set<string>,
  afterId?: number,
): Promise<{ hasMore: boolean; updated: number; lastId?: number }> {
  const limit = 80;
  const useKeyset = typeof afterId === "number" && Number.isFinite(afterId) && afterId >= 0;
  const rows = await queryAllOrEmpty(() =>
    useKeyset
      ? db
          .prepare(`SELECT id, key, url FROM ${table} WHERE id > ? ORDER BY id ASC LIMIT ?`)
          .bind(Math.floor(afterId), limit)
          .all<{ id: number; key: string; url: string }>()
      : db
          .prepare(`SELECT id, key, url FROM ${table} ORDER BY id ASC LIMIT ? OFFSET ?`)
          .bind(limit, offset)
          .all<{ id: number; key: string; url: string }>(),
  );
  if (!rows) return { hasMore: false, updated: 0 };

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
  return {
    hasMore: rows.length === limit,
    updated: stmts.length,
    lastId: rows[rows.length - 1]?.id,
  };
}

export async function runLightStage(
  db: D1Database,
  opts: MediaUrlRewriteOptions,
  emitOverride?: MediaEventEmitter | null,
): Promise<number> {
  const stmts: D1PreparedStatement[] = [];
  const nowIso = new Date().toISOString();

  const rewriteSettingKeys = Object.keys(SETTING_KEY_TO_KIND);
  const settingsPlaceholders = rewriteSettingKeys.map(() => "?").join(", ");
  const [usersRes, settingsRes] = await db.batch([
    db.prepare(
      "SELECT id, avatar_url FROM users WHERE avatar_url IS NOT NULL AND avatar_url != ''",
    ),
    db
      .prepare(`SELECT key, value_json FROM site_settings WHERE key IN (${settingsPlaceholders})`)
      .bind(...rewriteSettingKeys),
  ]);

  for (const u of (usersRes?.results ?? []) as Array<{ id: number; avatar_url: string }>) {
    const next = rewriteSingleMediaUrl(u.avatar_url, opts);
    if (next !== u.avatar_url) {
      stmts.push(
        db
          .prepare("UPDATE users SET avatar_url = ?, updated_at = ? WHERE id = ?")
          .bind(next, nowIso, u.id),
      );
    }
  }

  for (const row of (settingsRes?.results ?? []) as Array<{ key: string; value_json: string }>) {
    const kind = SETTING_KEY_TO_KIND[row.key];
    const mode = kind === "site_avatar" || kind === "site_favicon" ? "single" : "text";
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
  let totalUpdated = stmts.length;

  const normalizedOpts = {
    targetHost: opts.targetHost,
    oldHosts: opts.oldHosts,
    siteOrigin: opts.siteOrigin ?? "",
  };
  const { lightContributors } = await collectMediaRewriteContributors(db, emitOverride);
  for (const contrib of lightContributors) {
    totalUpdated += await contrib.run({
      db: db as unknown as RinD1Database,
      nowIso,
      opts: normalizedOpts,
      helpers: MEDIA_REWRITE_HELPERS,
    });
  }

  return totalUpdated;
}
