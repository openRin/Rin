import { METRIC, type MetricCode } from "./constants.ts";
import type { SpooledAnalyticsEvent } from "./spool.ts";

export const RECENT_RING_PLUGIN_ID = "analytics-insights";
export const RECENT_RING_KV_KEY = "recent_ring";
export const MAX_RECENT_RING_ITEMS = 200;
export const MAX_RECENT_RING_BYTES = 24 * 1024;

export const MAX_RING_PATH_LEN = 160;
export const MAX_RING_REFERER_LEN = 200;
export const MAX_RING_REGION_LEN = 48;
export const MAX_RING_IP_LEN = 48;

const textEncoder = new TextEncoder();

/**
 * Compact v1 ring envelope stored in `plugin_kv`:
 * - `t`: newest event Unix timestamp (seconds)
 * - `s`: deduplicated string table (`s[0]` is always `""`)
 * - `e`: newest-first tuples `[dt, metric, pathIdx, regionIdx, ipIdx, refererIdx]`
 *   where `dt = prevTs - ts >= 0`
 */
interface CompactRecentRingV1 {
  v: 1;
  t: number;
  s: string[];
  e: Array<[number, MetricCode, number, number, number, number]>;
}

function clampField(value: string | undefined, maxLen: number): string {
  if (!value) return "";
  return value.length > maxLen ? value.slice(0, maxLen) : value;
}

function serializeRingSlice(slice: readonly SpooledAnalyticsEvent[]): string {
  const newestTs = Math.trunc(slice[0]!.ts);
  const strings: string[] = [""];
  const stringIds = new Map<string, number>([["", 0]]);
  const intern = (raw: string | undefined, maxLen: number): number => {
    const val = clampField(raw, maxLen);
    const existing = stringIds.get(val);
    if (existing !== undefined) return existing;
    const id = strings.length;
    strings.push(val);
    stringIds.set(val, id);
    return id;
  };

  let prevTs = newestTs;
  const entries: CompactRecentRingV1["e"] = [];
  for (const ev of slice) {
    const ts = Math.trunc(ev.ts);
    const dt = prevTs >= ts ? prevTs - ts : 0;
    prevTs = ts;
    const metric: MetricCode = ev.metric === METRIC.COMMENT ? METRIC.COMMENT : METRIC.VISIT;
    entries.push([
      dt,
      metric,
      intern(ev.path, MAX_RING_PATH_LEN),
      intern(ev.region || "unknown", MAX_RING_REGION_LEN),
      intern(ev.ip || "unknown", MAX_RING_IP_LEN),
      intern(ev.referer, MAX_RING_REFERER_LEN),
    ]);
  }

  const envelope: CompactRecentRingV1 = {
    v: 1,
    t: newestTs,
    s: strings,
    e: entries,
  };
  return JSON.stringify(envelope);
}

export function encodeRecentRingJson(
  events: readonly SpooledAnalyticsEvent[],
  options?: { maxItems?: number; maxBytes?: number },
): string {
  const maxItems = Math.max(0, Math.floor(options?.maxItems ?? MAX_RECENT_RING_ITEMS));
  const maxBytes = Math.max(0, Math.floor(options?.maxBytes ?? MAX_RECENT_RING_BYTES));
  if (events.length === 0 || maxItems === 0 || maxBytes === 0) return "";

  const sorted = [...events]
    .filter(
      (ev) =>
        typeof ev.ts === "number" &&
        Number.isFinite(ev.ts) &&
        (ev.metric === METRIC.VISIT || ev.metric === METRIC.COMMENT) &&
        typeof ev.path === "string",
    )
    .sort((a, b) => b.ts - a.ts)
    .slice(0, maxItems);
  if (sorted.length === 0) return "";

  const fullJson = serializeRingSlice(sorted);
  if (textEncoder.encode(fullJson).byteLength <= maxBytes) {
    return fullJson;
  }

  // Binary search the largest newest-first prefix that fits within `maxBytes`.
  let lo = 1;
  let hi = sorted.length - 1;
  let best = "";
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const candidate = serializeRingSlice(sorted.slice(0, mid));
    if (textEncoder.encode(candidate).byteLength <= maxBytes) {
      best = candidate;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
}

export function decodeRecentRingJson(raw: string | null | undefined): SpooledAnalyticsEvent[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    console.warn("[analytics-insights] Failed parsing D1 recent ring buffer:", err);
    return [];
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    console.warn("[analytics-insights] Invalid D1 recent ring buffer envelope");
    return [];
  }

  const envelope = parsed as Partial<CompactRecentRingV1>;
  if (
    envelope.v !== 1 ||
    typeof envelope.t !== "number" ||
    !Number.isFinite(envelope.t) ||
    !Array.isArray(envelope.s) ||
    !Array.isArray(envelope.e)
  ) {
    console.warn("[analytics-insights] Unsupported D1 recent ring buffer format");
    return [];
  }

  const strings = envelope.s;
  const isValidStrIdx = (idx: unknown): idx is number =>
    typeof idx === "number" && Number.isInteger(idx) && idx >= 0 && idx < strings.length;

  let prevTs = Math.trunc(envelope.t);
  const out: SpooledAnalyticsEvent[] = [];
  for (const row of envelope.e) {
    if (!Array.isArray(row) || row.length !== 6) continue;
    const [dt, metric, pathIdx, regionIdx, ipIdx, refererIdx] = row;
    if (
      typeof dt !== "number" ||
      !Number.isFinite(dt) ||
      dt < 0 ||
      (metric !== METRIC.VISIT && metric !== METRIC.COMMENT) ||
      !isValidStrIdx(pathIdx) ||
      !isValidStrIdx(regionIdx) ||
      !isValidStrIdx(ipIdx) ||
      !isValidStrIdx(refererIdx)
    ) {
      continue;
    }
    const ts = prevTs - Math.trunc(dt);
    prevTs = ts;
    const path = strings[pathIdx];
    const region = strings[regionIdx];
    const ip = strings[ipIdx];
    const referer = strings[refererIdx];
    if (
      typeof path !== "string" ||
      typeof region !== "string" ||
      typeof ip !== "string" ||
      typeof referer !== "string"
    ) {
      continue;
    }
    out.push({
      ts,
      metric,
      path,
      region: region || "unknown",
      ip: ip || "unknown",
      referer,
    });
  }
  return out;
}

export function mergeRecentRingEvents(
  incoming: readonly SpooledAnalyticsEvent[],
  existing: readonly SpooledAnalyticsEvent[],
  options?: { dedupe?: boolean; maxItems?: number },
): SpooledAnalyticsEvent[] {
  const maxItems = Math.max(0, Math.floor(options?.maxItems ?? MAX_RECENT_RING_ITEMS));
  if (maxItems === 0) return [];
  const combined = [...incoming, ...existing];
  if (!options?.dedupe) {
    return combined.sort((a, b) => b.ts - a.ts).slice(0, maxItems);
  }
  const seen = new Set<string>();
  const deduped: SpooledAnalyticsEvent[] = [];
  for (const ev of combined) {
    const key = [
      Math.trunc(ev.ts),
      ev.metric,
      clampField(ev.path, MAX_RING_PATH_LEN),
      clampField(ev.region || "unknown", MAX_RING_REGION_LEN),
      clampField(ev.ip || "unknown", MAX_RING_IP_LEN),
      clampField(ev.referer, MAX_RING_REFERER_LEN),
    ].join("\0");
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(ev);
  }
  return deduped.sort((a, b) => b.ts - a.ts).slice(0, maxItems);
}

export function prepareReadRecentRingStatement(db: D1Database): D1PreparedStatement {
  return db
    .prepare("SELECT value_json FROM plugin_kv WHERE plugin_id = ? AND key = ? LIMIT 1")
    .bind(RECENT_RING_PLUGIN_ID, RECENT_RING_KV_KEY);
}

export function prepareReadRecentRingSizeStatement(db: D1Database): D1PreparedStatement {
  return db
    .prepare(
      "SELECT COALESCE(LENGTH(value_json), 0) AS bytes FROM plugin_kv WHERE plugin_id = ? AND key = ? LIMIT 1",
    )
    .bind(RECENT_RING_PLUGIN_ID, RECENT_RING_KV_KEY);
}

export function prepareWriteRecentRingStatement(
  db: D1Database,
  events: readonly SpooledAnalyticsEvent[],
  nowIso = new Date().toISOString(),
): D1PreparedStatement {
  const encoded = encodeRecentRingJson(events);
  return db
    .prepare(
      "INSERT INTO plugin_kv (plugin_id, key, value_json, updated_at) VALUES (?, ?, ?, ?) " +
        "ON CONFLICT(plugin_id, key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
    )
    .bind(RECENT_RING_PLUGIN_ID, RECENT_RING_KV_KEY, encoded, nowIso);
}
