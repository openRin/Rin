import type { LiveMediaRefRecord, MediaLiveRefContributor } from "@openrin/blog-core/events";
import type { MediaReferenceKind } from "@openrin/contracts";
import { batchStatements } from "@openrin/db";
import { encodeStorageKey } from "@openrin/server/storage";
import { collectMediaRefContributors, type MediaEventEmitter } from "./media-hooks.ts";
import { extractReferencedMediaKeys } from "./media-refs.ts";

export const INDEXED_ONLY_REF_KINDS = ["entry", "moment", "comment"] as const;

export const SETTING_KEY_TO_KIND: Record<string, MediaReferenceKind> = {
  "site.avatar": "site_avatar",
  "site.avatar_variants": "site_avatar",
  "site.favicon": "site_favicon",
  "site.favicon_variants": "site_favicon",
  "site.footer": "site_footer",
  "friends.notice": "friends_notice",
};

const EXCLUDED_LIVE_SETTING_KEYS_SQL = [
  "storage.s3",
  "media.compress_job",
  "media.url_rewrite_job",
  "media.refs_indexed",
  "media.refs_backfilling",
  "ai.translate_job",
  "analytics.insights.state",
  "r2.cache_config",
  "modules.states",
  "cache.epoch",
]
  .map((k) => `'${k}'`)
  .join(", ");

export const LIVE_SETTINGS_SQL = `SELECT key, value_json FROM site_settings WHERE key IN ('site.avatar', 'site.avatar_variants', 'site.favicon', 'site.favicon_variants', 'site.footer', 'friends.notice') OR (key NOT IN (${EXCLUDED_LIVE_SETTING_KEYS_SQL}) AND (instr(value_json, '/') > 0 OR instr(value_json, '.') > 0))`;

export type LiveLightweightMediaRef = LiveMediaRefRecord;

export interface LiveRefStatements {
  usersStmt: D1PreparedStatement;
  settingsStmt: D1PreparedStatement;
}

function collectSettingValues(
  value: unknown,
  texts: string[],
  directKeys: Set<string>,
  parentKey?: string,
): void {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return;
    texts.push(trimmed);
    if (parentKey === "key" && !/\s/.test(trimmed)) {
      directKeys.add(trimmed);
      directKeys.add(`/blob/${encodeStorageKey(trimmed)}`);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectSettingValues(item, texts, directKeys);
    }
    return;
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const hasUrlField = typeof record.url === "string" && record.url.trim().length > 0;
    for (const [k, item] of Object.entries(record)) {
      const treatAsStorageKey =
        k === "key" &&
        typeof item === "string" &&
        (hasUrlField || item.includes("/") || item.includes("."));
      collectSettingValues(item, texts, directKeys, treatAsStorageKey ? "key" : undefined);
    }
  }
}

export function extractMediaKeysFromSettingJson(valueJson: string): string[] {
  if (!valueJson) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(valueJson) as unknown;
  } catch {
    return extractReferencedMediaKeys([valueJson]);
  }
  const texts: string[] = [];
  const directKeys = new Set<string>();
  collectSettingValues(parsed, texts, directKeys);
  for (const key of extractReferencedMediaKeys(texts)) {
    directKeys.add(key);
  }
  return [...directKeys];
}

export function buildLiveRefStatements(rawDb: D1Database): LiveRefStatements {
  return {
    usersStmt: rawDb.prepare(
      "SELECT id, username, display_name, avatar_url FROM users WHERE avatar_url IS NOT NULL AND avatar_url != ''",
    ),
    settingsStmt: rawDb.prepare(LIVE_SETTINGS_SQL),
  };
}

export function extractLiveRefsFromBatchResults(
  usersRes: D1Result<unknown> | undefined,
  settingsRes: D1Result<unknown> | undefined,
): LiveLightweightMediaRef[] {
  const refs: LiveLightweightMediaRef[] = [];

  for (const u of (usersRes?.results ?? []) as Array<{
    id: number;
    username: string;
    display_name: string;
    avatar_url: string;
  }>) {
    if (!u.avatar_url) continue;
    const label = u.display_name || u.username;
    for (const mediaKey of extractReferencedMediaKeys([u.avatar_url])) {
      refs.push({ mediaKey, kind: "user_avatar", id: u.id, label });
    }
  }

  for (const s of (settingsRes?.results ?? []) as Array<{ key: string; value_json: string }>) {
    if (s.key === "storage.s3") continue;
    const kind = SETTING_KEY_TO_KIND[s.key] ?? "setting";
    for (const mediaKey of extractMediaKeysFromSettingJson(s.value_json)) {
      refs.push({ mediaKey, kind, id: 0, label: s.key });
    }
  }

  return refs;
}

export async function runLiveRefBatchWithContributors(
  rawDb: D1Database,
  prefixStmts: readonly D1PreparedStatement[],
  emitOverride?: MediaEventEmitter | null,
): Promise<{
  results: D1Result<unknown>[];
  coreOffset: number;
  contributorRefs: LiveLightweightMediaRef[];
}> {
  const { usersStmt, settingsStmt } = buildLiveRefStatements(rawDb);
  const { liveContributors } = await collectMediaRefContributors(rawDb, emitOverride);
  let activeContributors: MediaLiveRefContributor[] = [...liveContributors];

  while (true) {
    const contribStmts = activeContributors.flatMap((c) => c.statements as D1PreparedStatement[]);
    const allStmts = [...prefixStmts, usersStmt, settingsStmt, ...contribStmts];
    try {
      const results = await batchStatements(rawDb, allStmts, 50);
      const coreOffset = prefixStmts.length;
      const contribStart = coreOffset + 2;
      const contributorRefs: LiveLightweightMediaRef[] = [];
      let cursor = contribStart;
      for (const contrib of activeContributors) {
        const len = contrib.statements.length;
        contributorRefs.push(...contrib.parse(results, cursor));
        cursor += len;
      }
      return { results, coreOffset, contributorRefs };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const missingIdx = activeContributors.findIndex(
        (c) => c.table && msg.includes(`no such table: ${c.table}`),
      );
      if (missingIdx >= 0) {
        activeContributors = activeContributors.filter((_, i) => i !== missingIdx);
        continue;
      }
      throw err;
    }
  }
}

export async function queryLiveLightweightMediaRefs(
  rawDb: D1Database,
  emitOverride?: MediaEventEmitter | null,
): Promise<LiveLightweightMediaRef[]> {
  const { results, coreOffset, contributorRefs } = await runLiveRefBatchWithContributors(
    rawDb,
    [],
    emitOverride,
  );
  return [
    ...extractLiveRefsFromBatchResults(results[coreOffset], results[coreOffset + 1]),
    ...contributorRefs,
  ];
}
