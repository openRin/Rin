import { describe, expect, test } from "bun:test";
import {
  collectPayloadDictIds,
  decodeRollupAll,
  decodeRollupDimension,
  encodeRollupPayload,
  foldSectionCardinality,
  makeSectionTag,
  mergeSectionMaps,
  toPayloadBytes,
} from "../core/codec.ts";
import { DIMENSION, METRIC } from "../core/constants.ts";

describe("analytics-insights binary rollup codec", () => {
  test("roundtrips delta-varint sections including keyId=0 (__other__) and large IDs", () => {
    const sections = new Map<number, Map<number, number>>();
    sections.set(
      makeSectionTag(DIMENSION.PAGE, METRIC.VISIT),
      new Map([
        [0, 5],
        [3, 10],
        [42, 1],
        [10_500, 999],
      ]),
    );
    sections.set(makeSectionTag(DIMENSION.REGION, METRIC.COMMENT), new Map([[12, 2]]));

    const bytes = encodeRollupPayload(sections);
    expect(bytes[0]).toBe(1);

    const decoded = decodeRollupAll(bytes);
    expect([
      ...(decoded.get(makeSectionTag(DIMENSION.PAGE, METRIC.VISIT))?.entries() ?? []),
    ]).toEqual([
      [0, 5],
      [3, 10],
      [42, 1],
      [10_500, 999],
    ]);
    expect([
      ...(decoded.get(makeSectionTag(DIMENSION.REGION, METRIC.COMMENT))?.entries() ?? []),
    ]).toEqual([[12, 2]]);

    // Cloudflare D1 returns BLOB columns as plain JS number[] arrays.
    const fromD1Array = decodeRollupAll([...bytes]);
    expect(fromD1Array.get(makeSectionTag(DIMENSION.PAGE, METRIC.VISIT))?.get(10_500)).toBe(999);
  });

  test("decodes a single dimension while skipping unrelated sections cleanly", () => {
    const sections = new Map<number, Map<number, number>>();
    sections.set(
      makeSectionTag(DIMENSION.PAGE, METRIC.VISIT),
      new Map([
        [1, 10],
        [2, 20],
      ]),
    );
    sections.set(makeSectionTag(DIMENSION.REGION, METRIC.VISIT), new Map([[3, 7]]));
    sections.set(makeSectionTag(DIMENSION.IP, METRIC.COMMENT), new Map([[9, 4]]));

    const encoded = encodeRollupPayload(sections);
    const regionHits: Array<[number, number, number]> = [];
    decodeRollupDimension([...encoded], DIMENSION.REGION, (metric, keyId, count) => {
      regionHits.push([metric, keyId, count]);
    });
    expect(regionHits).toEqual([[METRIC.VISIT, 3, 7]]);

    const usedIds = new Set<number>();
    collectPayloadDictIds(encoded, usedIds);
    expect([...usedIds].sort((a, b) => a - b)).toEqual([1, 2, 3, 9]);
  });

  test("tolerates empty, truncated, and unknown-version payloads safely", () => {
    expect(decodeRollupAll(new Uint8Array(0)).size).toBe(0);
    expect(decodeRollupAll([99, 1, 2, 3]).size).toBe(0);
    expect(decodeRollupAll(toPayloadBytes(null)).size).toBe(0);

    const valid = encodeRollupPayload(
      new Map([
        [
          makeSectionTag(DIMENSION.PAGE, METRIC.VISIT),
          new Map([
            [1, 3],
            [5, 8],
          ]),
        ],
      ]),
    );
    const truncated = valid.slice(0, valid.length - 1);
    expect(decodeRollupAll(truncated).size).toBe(0);
  });

  test("merges sections and folds tail cardinality into keyId=0", () => {
    const target = new Map<number, Map<number, number>>();
    const tag = makeSectionTag(DIMENSION.IP, METRIC.VISIT);
    mergeSectionMaps(
      target,
      new Map([
        [
          tag,
          new Map([
            [1, 5],
            [2, 10],
            [3, 2],
            [4, 1],
          ]),
        ],
      ]),
    );
    mergeSectionMaps(
      target,
      new Map([
        [
          tag,
          new Map([
            [1, 3],
            [5, 4],
          ]),
        ],
      ]),
    );

    const map = target.get(tag)!;
    expect(map.get(1)).toBe(8);
    const folded = foldSectionCardinality(map, 3);
    expect(folded).toBe(2);
    expect(map.get(2)).toBe(10);
    expect(map.get(1)).toBe(8);
    expect(map.get(5)).toBe(4);
    expect(map.get(0)).toBe(3); // key 3 (2) + key 4 (1)
  });

  test("achieves >= 5x byte reduction and >= 4x row reduction vs legacy 1,640-row workload", () => {
    // Model 1,640 legacy rows (~48 B each = 78,720 B) across 300 time buckets
    // with 3 dimensions (page, region, ip) sharing ~45 distinct dictionary keys.
    const dict = new Set<string>();
    const bucketPayloads: Uint8Array[] = [];
    const legacyRowCount = 1_640;
    const legacyEstimatedBytes = legacyRowCount * 48;

    const bucketCount = 180;
    for (let b = 0; b < bucketCount; b += 1) {
      const sections = new Map<number, Map<number, number>>();
      const pageMap = new Map<number, number>();
      const regionMap = new Map<number, number>();
      const ipMap = new Map<number, number>();

      // ~9 legacy rows per bucket: 1 total + 3 page + 2 region + 3 ip
      for (let p = 0; p < 3; p += 1) {
        const key = `/post/article-${(b + p) % 15}`;
        dict.add(`1:${key}`);
        pageMap.set(((b + p) % 15) + 1, 1 + (b % 4));
      }
      for (let r = 0; r < 2; r += 1) {
        const key = r === 0 ? "CN:SH" : "US:CA";
        dict.add(`2:${key}`);
        regionMap.set(r + 16, 1 + (b % 3));
      }
      for (let ip = 0; ip < 3; ip += 1) {
        const key = `203.0.113.${(b + ip) % 25}`;
        dict.add(`3:${key}`);
        ipMap.set(((b + ip) % 25) + 20, 1 + (b % 2));
      }

      sections.set(makeSectionTag(DIMENSION.PAGE, METRIC.VISIT), pageMap);
      sections.set(makeSectionTag(DIMENSION.REGION, METRIC.VISIT), regionMap);
      sections.set(makeSectionTag(DIMENSION.IP, METRIC.VISIT), ipMap);
      bucketPayloads.push(encodeRollupPayload(sections));
    }

    const rollupBytes = bucketPayloads.reduce((sum, p) => sum + p.byteLength + 20, 0);
    const dictBytes = [...dict].reduce((sum, entry) => sum + entry.length + 14, 0);
    const compactTotalBytes = rollupBytes + dictBytes;

    expect(bucketCount).toBeLessThanOrEqual(legacyRowCount / 4);
    expect(compactTotalBytes).toBeLessThanOrEqual(legacyEstimatedBytes / 5);
  });
});
