import type { RinEnv } from "@openrin/server";
import { resolveMirrorBucket, resolveR2Bucket } from "@openrin/server/bindings";
import { METRIC, type MetricCode } from "./constants.ts";

export const ANALYTICS_SPOOL_PREFIX = "_rin_analytics_spool/";
/**
 * Legacy R2 key retained solely for one-time migration & deletion of older
 * public-bucket ring buffers. New ring data is stored in D1 `plugin_kv`.
 */
export const ANALYTICS_RECENT_KEY = "_rin_analytics_recent.json";
export const MAX_SPOOL_DRAIN_OBJECTS = 200;
export const MAX_SPOOL_DRAIN_BATCHES = 5;
const SPOOL_MAX_BATCH = 25;

/**
 * Prefer the private media bucket for analytics spool objects so internal NDJSON
 * visitor logs are never written to the public static mirror bucket when MEDIA_BUCKET is bound.
 */
export function resolveAnalyticsSpoolBucket(env: RinEnv | undefined): R2Bucket | undefined {
  if (!env) return undefined;
  return resolveR2Bucket(env)?.bucket ?? resolveMirrorBucket(env)?.bucket;
}

export interface SpooledAnalyticsEvent {
  ts: number;
  metric: MetricCode;
  path: string;
  region: string;
  ip: string;
  referer: string;
}

interface BucketSpoolState {
  events: SpooledAnalyticsEvent[];
  flushPromise: Promise<void> | null;
}

const bucketBuffers = new WeakMap<R2Bucket, BucketSpoolState>();

function buildSpoolObjectKey(nowSec: number): string {
  const tsPart = String(Math.max(0, Math.trunc(nowSec))).padStart(10, "0");
  const randPart = crypto.randomUUID().replace(/-/g, "").slice(0, 8);
  return `${ANALYTICS_SPOOL_PREFIX}${tsPart}_${randPart}.ndjson`;
}

export async function spoolAnalyticsEventsToR2(
  bucket: R2Bucket,
  events: readonly SpooledAnalyticsEvent[],
): Promise<string | null> {
  if (events.length === 0) return null;
  const maxTs = events.reduce((acc, ev) => Math.max(ev.ts, acc), events[0]!.ts);
  const key = buildSpoolObjectKey(maxTs);
  const body = `${events.map((ev) => JSON.stringify(ev)).join("\n")}\n`;
  await bucket.put(key, body, {
    httpMetadata: { contentType: "application/x-ndjson", cacheControl: "no-store" },
  });
  return key;
}

function getBucketState(bucket: R2Bucket): BucketSpoolState {
  let state = bucketBuffers.get(bucket);
  if (!state) {
    state = { events: [], flushPromise: null };
    bucketBuffers.set(bucket, state);
  }
  return state;
}

/**
 * Flushes all queued events for a bucket in batches without using waitUntil() or timers.
 * Concurrent callers share the in-flight flush loop so traffic bursts coalesce into fewer R2 puts.
 */
async function flushBucketAnalyticsSpool(bucket: R2Bucket): Promise<void> {
  const state = getBucketState(bucket);
  if (state.flushPromise) {
    await state.flushPromise;
    if (state.events.length === 0) return;
    return flushBucketAnalyticsSpool(bucket);
  }
  if (state.events.length === 0) return;

  const loop = (async () => {
    try {
      while (state.events.length > 0) {
        const batch = state.events.splice(0, SPOOL_MAX_BATCH);
        await spoolAnalyticsEventsToR2(bucket, batch);
      }
    } finally {
      state.flushPromise = null;
    }
  })();

  state.flushPromise = loop;
  await loop;
}

export async function enqueueSpooledAnalyticsEvent(
  bucket: R2Bucket,
  event: SpooledAnalyticsEvent,
): Promise<void> {
  const state = getBucketState(bucket);
  state.events.push(event);
  await flushBucketAnalyticsSpool(bucket);
}

function parseNdjsonEvents(raw: string): SpooledAnalyticsEvent[] {
  const out: SpooledAnalyticsEvent[] = [];
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as Partial<SpooledAnalyticsEvent>;
      if (
        typeof parsed.ts === "number" &&
        Number.isFinite(parsed.ts) &&
        (parsed.metric === METRIC.VISIT || parsed.metric === METRIC.COMMENT) &&
        typeof parsed.path === "string"
      ) {
        out.push({
          ts: Math.trunc(parsed.ts),
          metric: parsed.metric,
          path: parsed.path,
          region: typeof parsed.region === "string" ? parsed.region : "unknown",
          ip: typeof parsed.ip === "string" ? parsed.ip : "unknown",
          referer: typeof parsed.referer === "string" ? parsed.referer : "",
        });
      }
    } catch (err) {
      console.warn("[analytics-insights] Skipping malformed spool NDJSON line:", err);
    }
  }
  return out;
}

export async function drainSpooledAnalyticsEvents(
  bucket: R2Bucket,
  limitObjects = MAX_SPOOL_DRAIN_OBJECTS,
  excludeKeys?: ReadonlySet<string>,
  maxBatches = MAX_SPOOL_DRAIN_BATCHES,
): Promise<{ events: SpooledAnalyticsEvent[]; keys: string[] }> {
  const keys: string[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  const pageLimit = Math.max(1, Math.min(limitObjects, MAX_SPOOL_DRAIN_OBJECTS));

  for (let batch = 0; batch < Math.max(1, maxBatches) && keys.length < limitObjects; batch += 1) {
    const remaining = limitObjects - keys.length;
    const listed = await bucket.list({
      prefix: ANALYTICS_SPOOL_PREFIX,
      limit: Math.min(pageLimit, remaining),
      ...(cursor ? { cursor } : {}),
    });
    const objects = listed.objects ?? [];
    for (const obj of objects) {
      const key = obj.key;
      if (!key || excludeKeys?.has(key) || seen.has(key)) continue;
      seen.add(key);
      keys.push(key);
      if (keys.length >= limitObjects) break;
    }
    const nextCursor = (listed as { cursor?: string }).cursor;
    if (!listed.truncated || !nextCursor || nextCursor === cursor || objects.length === 0) {
      break;
    }
    cursor = nextCursor;
  }

  if (keys.length === 0) return { events: [], keys: [] };

  const events: SpooledAnalyticsEvent[] = [];
  const readableKeys: string[] = [];
  for (let i = 0; i < keys.length; i += 10) {
    const chunk = keys.slice(i, i + 10);
    await Promise.all(
      chunk.map(async (key) => {
        const obj = await bucket.get(key);
        if (!obj) return;
        readableKeys.push(key);
        const raw = await obj.text();
        events.push(...parseNdjsonEvents(raw));
      }),
    );
  }
  return { events, keys: readableKeys };
}

/**
 * Reads the legacy `_rin_analytics_recent.json` object from R2 solely for
 * one-time migration into D1 `plugin_kv` and subsequent deletion.
 * Returns `existed: true` even if JSON parsing fails so stale objects are purged.
 */
export async function readLegacyR2RecentRing(
  bucket: R2Bucket,
): Promise<{ existed: boolean; events: SpooledAnalyticsEvent[] }> {
  const obj = await bucket.get(ANALYTICS_RECENT_KEY);
  if (!obj) return { existed: false, events: [] };
  try {
    const parsed = JSON.parse(await obj.text()) as unknown;
    if (!Array.isArray(parsed)) {
      console.warn("[analytics-insights] Legacy R2 recent ring buffer is not an array");
      return { existed: true, events: [] };
    }
    const events: SpooledAnalyticsEvent[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Partial<SpooledAnalyticsEvent>;
      if (
        typeof rec.ts === "number" &&
        Number.isFinite(rec.ts) &&
        (rec.metric === METRIC.VISIT || rec.metric === METRIC.COMMENT) &&
        typeof rec.path === "string"
      ) {
        events.push({
          ts: Math.trunc(rec.ts),
          metric: rec.metric,
          path: rec.path,
          region: typeof rec.region === "string" ? rec.region : "unknown",
          ip: typeof rec.ip === "string" ? rec.ip : "unknown",
          referer: typeof rec.referer === "string" ? rec.referer : "",
        });
      }
    }
    return { existed: true, events };
  } catch (err) {
    console.warn("[analytics-insights] Failed parsing legacy R2 recent ring buffer:", err);
    return { existed: true, events: [] };
  }
}

export async function readUncompactedSpooledEvents(
  bucket: R2Bucket,
  maxObjects = 50,
  excludeKeys?: ReadonlySet<string>,
): Promise<SpooledAnalyticsEvent[]> {
  const listed = await bucket.list({ prefix: ANALYTICS_SPOOL_PREFIX, limit: maxObjects });
  const keys = (listed.objects ?? [])
    .map((o) => o.key)
    .filter((k) => Boolean(k) && !excludeKeys?.has(k));
  const spooled: SpooledAnalyticsEvent[] = [];
  if (keys.length === 0) return spooled;
  await Promise.all(
    keys.map(async (key) => {
      const obj = await bucket.get(key);
      if (!obj) return;
      spooled.push(...parseNdjsonEvents(await obj.text()));
    }),
  );
  return spooled;
}
