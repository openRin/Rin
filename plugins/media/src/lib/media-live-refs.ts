import type { MediaReferenceKind } from "@openrin/contracts";
import { encodeStorageKey } from "@openrin/server/storage";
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

export interface LiveLightweightMediaRef {
  mediaKey: string;
  kind: MediaReferenceKind;
  id: number;
  label: string;
}

export interface LiveRefStatements {
  usersStmt: D1PreparedStatement;
  settingsStmt: D1PreparedStatement;
  friendsStmt: D1PreparedStatement;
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
    friendsStmt: rawDb.prepare("SELECT id, name, avatar_url FROM friends WHERE avatar_url != ''"),
  };
}

export function extractLiveRefsFromBatchResults(
  usersRes: D1Result<unknown> | undefined,
  settingsRes: D1Result<unknown> | undefined,
  friendsRes?: D1Result<unknown> | undefined,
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

  for (const f of (friendsRes?.results ?? []) as Array<{
    id: number;
    name: string;
    avatar_url: string;
  }>) {
    if (!f.avatar_url) continue;
    for (const mediaKey of extractReferencedMediaKeys([f.avatar_url])) {
      refs.push({ mediaKey, kind: "friend", id: f.id, label: f.name });
    }
  }

  return refs;
}

export async function queryLiveLightweightMediaRefs(
  rawDb: D1Database,
): Promise<LiveLightweightMediaRef[]> {
  const { usersStmt, settingsStmt, friendsStmt } = buildLiveRefStatements(rawDb);
  try {
    const [usersRes, settingsRes, friendsRes] = await rawDb.batch([
      usersStmt,
      settingsStmt,
      friendsStmt,
    ]);
    return extractLiveRefsFromBatchResults(usersRes, settingsRes, friendsRes);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!msg.includes("no such table: friends")) {
      throw err;
    }
    const [usersRes, settingsRes] = await rawDb.batch([usersStmt, settingsStmt]);
    return extractLiveRefsFromBatchResults(usersRes, settingsRes);
  }
}
