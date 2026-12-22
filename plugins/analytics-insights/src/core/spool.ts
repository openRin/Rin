import { METRIC, type MetricCode } from "./constants.ts";

export const ANALYTICS_SPOOL_PREFIX = "_rin_analytics_spool/";
export const ANALYTICS_RECENT_KEY = "_rin_analytics_recent.json";
export const MAX_SPOOL_DRAIN_OBJECTS = 200;
export const MAX_RECENT_RING_ITEMS = 200;
export const SPOOL_MAX_BATCH = 25;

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
export async function flushBucketAnalyticsSpool(bucket: R2Bucket): Promise<void> {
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
): Promise<{ events: SpooledAnalyticsEvent[]; keys: string[] }> {
  const listed = await bucket.list({ prefix: ANALYTICS_SPOOL_PREFIX, limit: limitObjects });
  const keys = (listed.objects ?? []).map((o) => o.key).filter(Boolean);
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

export async function readRecentRingBuffer(bucket: R2Bucket): Promise<SpooledAnalyticsEvent[]> {
  const obj = await bucket.get(ANALYTICS_RECENT_KEY);
  if (!obj) return [];
  try {
    const parsed = JSON.parse(await obj.text()) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is SpooledAnalyticsEvent =>
        Boolean(item) &&
        typeof item === "object" &&
        typeof (item as SpooledAnalyticsEvent).ts === "number" &&
        typeof (item as SpooledAnalyticsEvent).path === "string",
    );
  } catch (err) {
    console.warn("[analytics-insights] Failed parsing R2 recent ring buffer:", err);
    return [];
  }
}

export async function appendRecentRingBuffer(
  bucket: R2Bucket,
  newEvents: readonly SpooledAnalyticsEvent[],
): Promise<void> {
  if (newEvents.length === 0) return;
  const existing = await readRecentRingBuffer(bucket);
  const merged = [...newEvents, ...existing]
    .sort((a, b) => b.ts - a.ts)
    .slice(0, MAX_RECENT_RING_ITEMS);
  await bucket.put(ANALYTICS_RECENT_KEY, JSON.stringify(merged), {
    httpMetadata: { contentType: "application/json", cacheControl: "no-store" },
  });
}

export async function readUncompactedSpooledEvents(
  bucket: R2Bucket,
  maxObjects = 50,
): Promise<SpooledAnalyticsEvent[]> {
  const listed = await bucket.list({ prefix: ANALYTICS_SPOOL_PREFIX, limit: maxObjects });
  const keys = (listed.objects ?? []).map((o) => o.key).filter(Boolean);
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

export async function readRecentSpooledAndRingEvents(
  bucket: R2Bucket,
  maxObjects = 20,
): Promise<SpooledAnalyticsEvent[]> {
  const [spooled, ring] = await Promise.all([
    readUncompactedSpooledEvents(bucket, maxObjects),
    readRecentRingBuffer(bucket),
  ]);
  return [...spooled, ...ring].sort((a, b) => b.ts - a.ts);
}
