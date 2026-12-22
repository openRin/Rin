import type { RinEnv } from "@openrin/server";
import { resolveAnalyticsEngine, resolveMirrorBucket } from "@openrin/server/bindings";
import { enqueueOpportunisticCompaction } from "./compactor.ts";
import { DIMENSION, floorToStep, METRIC, type MetricCode, TIER, TIER_STEP } from "./constants.ts";
import { normalizePagePath, normalizeRefererKey, sanitizeRefererUrl } from "./referer.ts";
import { enqueueSpooledAnalyticsEvent } from "./spool.ts";

export { normalizePagePath, normalizeRefererKey, sanitizeRefererUrl };

export function isInsightsEnabledFromSettingsJson(rawJson: string | undefined): boolean {
  if (!rawJson) return true;
  try {
    const parsed = JSON.parse(rawJson) as Record<string, unknown>;
    return parsed["analytics-insights"] !== false;
  } catch {
    return true;
  }
}

function expandIpv6Hextets(addr: string): string[] | null {
  const parts = addr.split("::");
  if (parts.length > 2) return null;
  const left = parts[0] ? parts[0].split(":").filter(Boolean) : [];
  const right = parts[1] ? parts[1].split(":").filter(Boolean) : [];

  if (parts.length === 1 && left.length !== 8) return null;
  const missing = 8 - (left.length + right.length);
  if (parts.length === 2 && missing < 1) return null;

  const full =
    parts.length === 2 ? [...left, ...Array.from({ length: missing }, () => "0"), ...right] : left;

  const normalized: string[] = [];
  for (const hex of full) {
    if (!/^[0-9a-f]{1,4}$/i.test(hex)) return null;
    normalized.push(hex.toLowerCase().replace(/^0+(?=.)/, ""));
  }
  return normalized;
}

export function normalizeIpKey(rawIp: string | null | undefined): string {
  if (!rawIp) return "unknown";
  let ip = rawIp.split(",")[0]?.trim() ?? "";
  if (!ip) return "unknown";

  if (ip.startsWith("[")) {
    const end = ip.indexOf("]");
    if (end > 1) ip = ip.slice(1, end);
  } else if (/^\d+\.\d+\.\d+\.\d+:\d+$/.test(ip)) {
    ip = ip.slice(0, ip.lastIndexOf(":"));
  }

  if (ip.startsWith("::ffff:")) {
    const mapped = ip.slice(7);
    if (/^\d+\.\d+\.\d+\.\d+$/.test(mapped)) ip = mapped;
  }

  if (/^\d+\.\d+\.\d+\.\d+$/.test(ip)) return ip.slice(0, 48);

  if (ip.includes(":")) {
    const hextets = expandIpv6Hextets(ip);
    if (hextets) return `${hextets.slice(0, 4).join(":")}::/64`.slice(0, 48);
    return ip.toLowerCase().slice(0, 48);
  }

  return ip.slice(0, 48);
}

interface CfGeoFields {
  country?: unknown;
  region?: unknown;
  regionCode?: unknown;
}

export function normalizeRegionKey(request: Request): string {
  const cf = (request as Request & { cf?: CfGeoFields }).cf;
  const rawCountry =
    (typeof cf?.country === "string" && cf.country.trim()) ||
    request.headers.get("cf-ipcountry")?.trim() ||
    "";

  const countryUpper = rawCountry.toUpperCase();
  if (!countryUpper || countryUpper === "XX") return "unknown";
  const country = countryUpper === "T1" ? "TOR" : countryUpper.slice(0, 16);

  const rawRegion =
    typeof cf?.regionCode === "string" && cf.regionCode.trim()
      ? cf.regionCode.trim()
      : typeof cf?.region === "string" && cf.region.trim()
        ? cf.region.trim()
        : "";
  const sanitizedRegion = rawRegion.replace(/[\r\n\t:]+/g, " ").trim();
  if (!sanitizedRegion || sanitizedRegion.toUpperCase() === "XX") return country;
  return `${country}:${sanitizedRegion}`.slice(0, 48);
}

export interface AnalyticsEventInput {
  metric: MetricCode;
  pagePath: string;
  ip: string;
  region: string;
  referer?: string;
  siteOrigin?: string;
  nowSec?: number;
  entryId?: number;
}

function fnv1aHex(value: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function writeAnalyticsEnginePoint(
  env: RinEnv | undefined,
  input: {
    metric: "visit" | "comment";
    pagePath: string;
    region: string;
    ip: string;
    refererKey: string;
    resourceId?: number;
  },
): boolean {
  if (!env) return false;
  const dataset = resolveAnalyticsEngine(env);
  if (!dataset) return false;
  try {
    dataset.binding.writeDataPoint({
      indexes: [input.pagePath.slice(0, 96)],
      blobs: [
        input.metric,
        input.pagePath.slice(0, 96),
        (input.region || "unknown").slice(0, 48),
        fnv1aHex(input.ip),
        input.resourceId !== undefined ? String(input.resourceId) : "",
        input.refererKey.slice(0, 64),
      ],
      doubles: [1, input.resourceId ?? 0],
    });
    return true;
  } catch {
    return false;
  }
}

export function prepareAnalyticsEventStatement(
  db: D1Database,
  input: AnalyticsEventInput,
  env?: RinEnv,
): D1PreparedStatement {
  const nowSec = input.nowSec ?? Math.floor(Date.now() / 1000);
  const normalizedPath = normalizePagePath(input.pagePath);
  const normalizedRegion = input.region || "unknown";
  const normalizedIp = normalizeIpKey(input.ip);
  const siteOrigin = input.siteOrigin ?? (env as { SITE_ORIGIN?: string } | undefined)?.SITE_ORIGIN;
  const sanitizedReferer = sanitizeRefererUrl(input.referer, siteOrigin, normalizedPath);
  const refererKey = normalizeRefererKey(sanitizedReferer);

  writeAnalyticsEnginePoint(env, {
    metric: input.metric === METRIC.COMMENT ? "comment" : "visit",
    pagePath: normalizedPath,
    region: normalizedRegion,
    ip: normalizedIp,
    refererKey,
    resourceId: input.entryId,
  });

  return db
    .prepare(
      "INSERT INTO analytics_events (ts, metric, path, region, ip, referer) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(nowSec, input.metric, normalizedPath, normalizedRegion, normalizedIp, sanitizedReferer);
}

function prepareLegacyBucketStatement(
  db: D1Database,
  input: AnalyticsEventInput,
): D1PreparedStatement {
  const bucketTs = floorToStep(
    input.nowSec ?? Math.floor(Date.now() / 1000),
    TIER_STEP[TIER.FINE_5M],
  );
  const [p, r, ip, m] = [
    normalizePagePath(input.pagePath),
    input.region || "unknown",
    normalizeIpKey(input.ip),
    input.metric,
  ];
  const sql =
    "INSERT INTO analytics_buckets (tier, dimension, bucket_ts, metric, dim_key, count) VALUES " +
    "(?, ?, ?, ?, ?, 1), (?, ?, ?, ?, ?, 1), (?, ?, ?, ?, ?, 1), (?, ?, ?, ?, ?, 1) " +
    "ON CONFLICT(tier, dimension, bucket_ts, metric, dim_key) DO UPDATE SET count = analytics_buckets.count + 1";
  return db
    .prepare(sql)
    .bind(
      TIER.FINE_5M,
      DIMENSION.TOTAL,
      bucketTs,
      m,
      "all",
      TIER.FINE_5M,
      DIMENSION.PAGE,
      bucketTs,
      m,
      p,
      TIER.FINE_5M,
      DIMENSION.REGION,
      bucketTs,
      m,
      r,
      TIER.FINE_5M,
      DIMENSION.IP,
      bucketTs,
      m,
      ip,
    );
}

export async function recordAnalyticsEvent(
  db: D1Database,
  input: AnalyticsEventInput,
  env?: RinEnv,
): Promise<void> {
  const mirrorBucket = env ? resolveMirrorBucket(env)?.bucket : undefined;
  if (mirrorBucket) {
    const nowSec = input.nowSec ?? Math.floor(Date.now() / 1000);
    const normalizedPath = normalizePagePath(input.pagePath);
    const normalizedRegion = input.region || "unknown";
    const normalizedIp = normalizeIpKey(input.ip);
    const siteOrigin =
      input.siteOrigin ?? (env as { SITE_ORIGIN?: string } | undefined)?.SITE_ORIGIN;
    const sanitizedReferer = sanitizeRefererUrl(input.referer, siteOrigin, normalizedPath);
    const refererKey = normalizeRefererKey(sanitizedReferer);

    writeAnalyticsEnginePoint(env, {
      metric: input.metric === METRIC.COMMENT ? "comment" : "visit",
      pagePath: normalizedPath,
      region: normalizedRegion,
      ip: normalizedIp,
      refererKey,
      resourceId: input.entryId,
    });

    await enqueueSpooledAnalyticsEvent(mirrorBucket, {
      ts: nowSec,
      metric: input.metric,
      path: normalizedPath,
      region: normalizedRegion,
      ip: normalizedIp,
      referer: sanitizedReferer,
    });
    return;
  }

  const stmt = prepareAnalyticsEventStatement(db, input, env);
  try {
    await stmt.run();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("no such table: analytics_events")) {
      try {
        await prepareLegacyBucketStatement(db, input).run();
      } catch (legacyErr) {
        const legacyMsg = legacyErr instanceof Error ? legacyErr.message : String(legacyErr);
        if (legacyMsg.includes("no such table: analytics_buckets")) return;
        throw legacyErr;
      }
      return;
    }
    throw error;
  }
}

export interface InsightsVisitSinkInput {
  pagePath: string;
  ip: string;
  region: string;
  referer?: string;
  entryId?: number;
}

export function createInsightsVisitSink() {
  return {
    isEnabledFromSettingsJson: isInsightsEnabledFromSettingsJson,
    normalizeRegionKey,
    sanitizeRefererUrl,
    usesR2Spool(env?: RinEnv): boolean {
      return Boolean(env && resolveMirrorBucket(env)?.bucket);
    },
    prepareVisitStatement(
      db: D1Database,
      input: InsightsVisitSinkInput,
      env?: RinEnv,
    ): D1PreparedStatement {
      return prepareAnalyticsEventStatement(db, { ...input, metric: METRIC.VISIT }, env);
    },
    recordVisit(db: D1Database, input: InsightsVisitSinkInput, env?: RinEnv): Promise<void> {
      return recordAnalyticsEvent(db, { ...input, metric: METRIC.VISIT }, env);
    },
    maybeCompactInBackground(env?: RinEnv): void {
      enqueueOpportunisticCompaction(env);
    },
  };
}
