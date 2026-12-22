import { describe, expect, test } from "bun:test";
import { METRIC } from "../core/constants.ts";
import {
  decodeRecentRingJson,
  encodeRecentRingJson,
  MAX_RECENT_RING_BYTES,
  MAX_RECENT_RING_ITEMS,
  mergeRecentRingEvents,
} from "../core/recent-ring.ts";
import type { SpooledAnalyticsEvent } from "../core/spool.ts";

const encoder = new TextEncoder();

describe("analytics-insights compact D1 recent ring", () => {
  test("round-trips visits, comments, Unicode paths, identical timestamps, and empty referers", () => {
    const baseTs = 1_766_000_000;
    const events: SpooledAnalyticsEvent[] = [
      {
        ts: baseTs - 30,
        metric: METRIC.VISIT,
        path: "/post/你好世界",
        region: "CN:SH",
        ip: "203.0.113.10",
        referer: "https://www.google.com/search",
      },
      {
        ts: baseTs,
        metric: METRIC.COMMENT,
        path: "/post/edge-notes",
        region: "US:CA",
        ip: "198.51.100.7",
        referer: "",
      },
      {
        ts: baseTs,
        metric: METRIC.VISIT,
        path: "/post/edge-notes",
        region: "US:CA",
        ip: "198.51.100.7",
        referer: "",
      },
    ];

    const encoded = encodeRecentRingJson(events);
    expect(encoded.length).toBeGreaterThan(0);
    const decoded = decodeRecentRingJson(encoded);
    expect(decoded).toHaveLength(3);
    expect(decoded[0]).toEqual(events[1]!);
    expect(decoded[1]).toEqual(events[2]!);
    expect(decoded[2]).toEqual(events[0]!);
  });

  test("compresses 200 typical blog visits well under 10 KiB vs naive object JSON", () => {
    const baseTs = 1_766_000_000;
    const paths = [
      "/",
      "/archive",
      "/post/cloudflare-workers-guide",
      "/post/d1-free-tier-budget",
      "/post/openrin-release-notes",
      "/tags/cloudflare",
      "/friends",
      "/moments",
    ];
    const regions = ["CN:SH", "CN:BJ", "US:CA", "JP:13", "SG", "DE"];
    const referers = [
      "",
      "https://www.google.com/search",
      "https://github.com/openRin/Rin",
      "https://t.co/abc123",
      "/archive",
    ];
    const events: SpooledAnalyticsEvent[] = Array.from({ length: 200 }, (_, i) => ({
      ts: baseTs - i * 45,
      metric: i % 15 === 0 ? METRIC.COMMENT : METRIC.VISIT,
      path: paths[i % paths.length]!,
      region: regions[i % regions.length]!,
      ip: `198.51.100.${(i % 60) + 1}`,
      referer: referers[i % referers.length]!,
    }));

    const naiveBytes = encoder.encode(JSON.stringify(events)).byteLength;
    const compactJson = encodeRecentRingJson(events);
    const compactBytes = encoder.encode(compactJson).byteLength;

    expect(decodeRecentRingJson(compactJson)).toHaveLength(MAX_RECENT_RING_ITEMS);
    expect(compactBytes).toBeLessThan(10 * 1024);
    expect(compactBytes).toBeLessThan(naiveBytes / 2);
  });

  test("enforces hard 24 KiB UTF-8 byte ceiling on adversarial max-length unique events", () => {
    const baseTs = 1_766_000_000;
    const events: SpooledAnalyticsEvent[] = Array.from({ length: 200 }, (_, i) => ({
      ts: baseTs - i,
      metric: METRIC.VISIT,
      path: `/post/${i}-${"a".repeat(220)}`,
      region: `US:${String(i).padStart(2, "0")}-${"r".repeat(60)}`,
      ip: `2001:db8:${i.toString(16)}::/64`,
      referer: `https://ref-${i}.example.com/${"q".repeat(250)}`,
    }));

    const compactJson = encodeRecentRingJson(events);
    const compactBytes = encoder.encode(compactJson).byteLength;
    expect(compactBytes).toBeGreaterThan(0);
    expect(compactBytes).toBeLessThanOrEqual(MAX_RECENT_RING_BYTES);

    const decoded = decodeRecentRingJson(compactJson);
    expect(decoded.length).toBeGreaterThan(0);
    expect(decoded.length).toBeLessThan(200);
    // Newest event is preserved with clamped fields.
    expect(decoded[0]?.ts).toBe(baseTs);
    expect(decoded[0]?.path.length).toBe(160);
    expect(decoded[0]?.referer.length).toBe(200);
    expect(decoded[0]?.region.length).toBe(48);
  });

  test("dedupes idempotently when requested and tolerates corrupt JSON", () => {
    const ev: SpooledAnalyticsEvent = {
      ts: 1_766_000_000,
      metric: METRIC.VISIT,
      path: "/post/a",
      region: "US",
      ip: "198.51.100.1",
      referer: "",
    };
    expect(mergeRecentRingEvents([ev], [ev], { dedupe: true })).toHaveLength(1);
    expect(mergeRecentRingEvents([ev], [ev], { dedupe: false })).toHaveLength(2);

    const warnings: unknown[] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      warnings.push(args);
    };
    try {
      expect(decodeRecentRingJson("{not-json")).toEqual([]);
      expect(decodeRecentRingJson(JSON.stringify({ v: 2, t: 0, s: [], e: [] }))).toEqual([]);
      expect(decodeRecentRingJson("")).toEqual([]);
    } finally {
      console.warn = origWarn;
    }
    expect(warnings).toHaveLength(2);
  });
});
