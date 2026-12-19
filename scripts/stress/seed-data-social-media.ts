/// <reference types="bun" />
import type { Database } from "bun:sqlite";
import { createPrng } from "./harness.ts";

const VALID_BLURHASH = "LEHV6nWB2yk8pyo0adR*.7kCMdnj";
const RASTER_MIMES = ["image/png", "image/jpeg", "image/webp", "image/avif"] as const;
const VARIANT_PRESETS = [
  { preset: "xs", width: 160, height: 160, mime: "image/webp", size: 4200 },
  { preset: "sm", width: 480, height: 270, mime: "image/webp", size: 18500 },
  { preset: "lg", width: 1200, height: 675, mime: "image/webp", size: 74000 },
] as const;

function buildHllTemplateBase64(): string {
  // 1024-byte HyperLogLog register buffer -> 1,368-char base64 (~1.4 KB)
  const buf = new Uint8Array(1024);
  for (let i = 0; i < buf.length; i += 1) {
    buf[i] = (i * 7 + 3) % 14;
  }
  return Buffer.from(buf).toString("base64");
}

function isoAt(baseSec: number, offsetSec: number): string {
  return new Date((baseSec + offsetSec) * 1000).toISOString();
}

export function seedCommentsFriendsMoments(db: Database, nowSec: number): void {
  const rng = createPrng(0x3003);
  const nowIso = isoAt(nowSec, 0);

  // 200,000 comments:
  //   Top 10 viral entries hold 5,500 each = 55,000 (with 6-level reply threads depth 0..5)
  //   Remaining 145,000 distributed over entries 11..14,000
  //   Status exact counts: 150 pending, 1,850 rejected, 198,000 approved
  const insertComment = db.prepare(
    `INSERT INTO comments (id, entry_id, user_id, parent_id, guest_name, guest_email, guest_website, content, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const pickStatus = (id: number): "pending" | "rejected" | "approved" => {
    if (id <= 150) return "pending";
    if (id <= 2000) return "rejected";
    return "approved";
  };

  let commentId = 0;
  for (let entryId = 1; entryId <= 10; entryId += 1) {
    let prevRootId = 0;
    const threadChain: number[] = [];
    for (let i = 0; i < 5500; i += 1) {
      commentId += 1;
      const depth = i % 6;
      const parentId = depth === 0 ? null : (threadChain[depth - 1] ?? prevRootId);
      if (depth === 0) {
        prevRootId = commentId;
        threadChain.length = 0;
      }
      threadChain[depth] = commentId;

      const dirty = commentId % 97 === 0;
      const content = dirty
        ? `<script>alert(${commentId})</script><img src="/blob/uploads/asset-${(commentId % 1000) + 1}.webp" onerror="alert(1)">`
        : `Comment #${commentId} on viral entry ${entryId} depth ${depth}`;
      const ts = isoAt(nowSec, -(200_000 - commentId) * 15);
      insertComment.run(
        commentId,
        entryId,
        commentId % 3 === 0 ? null : (commentId % 2000) + 1,
        parentId,
        commentId % 3 === 0 ? `Guest ${commentId}` : "",
        commentId % 3 === 0 ? `guest${commentId}@example.invalid` : "",
        commentId % 10 === 0 ? "https://guest.example.invalid" : "",
        content,
        pickStatus(commentId),
        ts,
        ts,
      );
    }
  }

  for (let i = 0; i < 145_000; i += 1) {
    commentId += 1;
    const entryId = 11 + rng.int(0, 13_989);
    const parentId = i > 10 && i % 5 === 0 ? commentId - rng.int(1, 5) : null;
    const ts = isoAt(nowSec, -(200_000 - commentId) * 15);
    insertComment.run(
      commentId,
      entryId,
      commentId % 2 === 0 ? null : (commentId % 2000) + 1,
      parentId,
      commentId % 2 === 0 ? `Visitor ${commentId}` : "",
      commentId % 2 === 0 ? `v${commentId}@example.invalid` : "",
      "",
      commentId % 123 === 0
        ? `Dirty %_ comment <img src=x onerror=alert(1)> /blob/uploads/asset-1.webp`
        : `Discussion comment #${commentId}`,
      pickStatus(commentId),
      ts,
      ts,
    );
  }

  // 2,000 friends with mixed rank_key, health_status, avatars, last_checked_at
  const insertFriend = db.prepare(
    `INSERT INTO friends (id, name, description, avatar_url, site_url, rss_url, user_id, status, health_status, last_checked_at, sort_order, rank_key, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (let id = 1; id <= 2000; id += 1) {
    const status = id <= 1700 ? "approved" : id <= 1850 ? "pending" : "rejected";
    const health = id % 10 === 0 ? "dead" : id % 5 === 0 ? "unknown" : "healthy";
    const hasRank = id % 3 !== 0;
    const rankKey = hasRank ? `a${String(id).padStart(5, "0")}` : "";
    const avatarUrl =
      id % 15 === 0
        ? `/blob/uploads/dirty-${id}.svg`
        : id % 7 === 0
          ? `https://ext.example.invalid/avatar-${id}.png`
          : `/blob/uploads/asset-${(id % 500) + 1}.webp`;
    const lastChecked = id % 6 === 0 ? null : isoAt(nowSec, -86400 * (id % 90) - (id % 3600));
    insertFriend.run(
      id,
      `Friend ${id}`,
      id % 11 === 0 ? `<b onmouseover=x>Desc ${id}</b>` : `Blog friend #${id}`,
      avatarUrl,
      `https://friend-${id}.example.invalid`,
      id % 2 === 0 ? `https://friend-${id}.example.invalid/rss.xml` : null,
      id % 4 === 0 ? (id % 2000) + 1 : null,
      status,
      health,
      lastChecked,
      id,
      rankKey,
      isoAt(nowSec, -id * 1200),
      nowIso,
    );
  }

  // 10,000 moments with dirty/multilingual translations_json
  const insertMoment = db.prepare(
    `INSERT INTO moments (id, author_id, content_md, rendered_html, media_json, translations_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (let id = 1; id <= 10_000; id += 1) {
    const ts = isoAt(nowSec, -id * 600);
    const translations =
      id % 3 === 0
        ? JSON.stringify({
            en: { contentMd: `Moment #${id} in English`, renderedHtml: `<p>Moment #${id}</p>` },
            ja: { contentMd: `モーメント #${id}`, renderedHtml: `<p>モーメント #${id}</p>` },
          })
        : "{}";
    const media =
      id % 4 === 0 ? JSON.stringify([`/blob/uploads/asset-${(id % 2000) + 1}.webp`]) : "[]";
    insertMoment.run(
      id,
      (id % 2000) + 1,
      id % 50 === 0 ? `Dirty moment %_ <script>x</script> #${id}` : `Short note #${id}`,
      `<p>Short note #${id}</p>`,
      media,
      translations,
      ts,
      ts,
    );
  }
}

export function seedMediaAndAnalytics(db: Database, nowSec: number): void {
  const rng = createPrng(0x4004);
  const nowIso = isoAt(nowSec, 0);

  // 20,000 media_assets:
  //   1..500     => raster assets with blurhash = '' (EXACT 500 missing blurhash!)
  //   501..19500 => raster with valid blurhash (incl. 0-dim & huge-dim & corrupted URL dirty rows)
  //   19501..20000 => SVG/GIF/PDF dirty non-raster with non-empty blurhash sentinel 'n/a'
  const insertAsset = db.prepare(
    `INSERT INTO media_assets (id, key, url, mime_type, size_bytes, width, height, blurhash, storage_backend, uploader_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'r2', ?, ?)`,
  );
  for (let id = 1; id <= 20_000; id += 1) {
    let mime: string = RASTER_MIMES[id % RASTER_MIMES.length]!;
    let width: number | null = 1600;
    let height: number | null = 900;
    let blurhash = VALID_BLURHASH;
    let key = `uploads/asset-${id}.webp`;
    let url = `/blob/uploads/asset-${id}.webp`;

    if (id <= 500) {
      blurhash = "";
    } else if (id > 19_500) {
      const extKind = id % 3;
      if (extKind === 0) {
        mime = "image/svg+xml";
        key = `uploads/dirty-${id}.svg`;
        url = `/blob/uploads/dirty-${id}.svg`;
      } else if (extKind === 1) {
        mime = "image/gif";
        key = `uploads/dirty-${id}.gif`;
        url = `/blob/uploads/dirty-${id}.gif`;
      } else {
        mime = "application/pdf";
        key = `uploads/dirty-${id}.pdf`;
        url = `/blob/uploads/dirty-${id}.pdf`;
        width = null;
        height = null;
      }
      blurhash = "n/a";
    } else if (id % 500 === 0) {
      width = 0;
      height = 0;
    } else if (id % 501 === 0) {
      width = 99_999;
      height = 99_999;
      url = `/blob/uploads/asset%20<${id}>.webp`;
    }

    insertAsset.run(
      id,
      key,
      url,
      mime,
      rng.int(4_000, 1_500_000),
      width,
      height,
      blurhash,
      (id % 2000) + 1,
      isoAt(nowSec, -id * 300),
    );
  }

  // 45,000 media_variants (assets 1..15,000 x 3 presets)
  const insertVariant = db.prepare(
    `INSERT INTO media_variants (asset_id, preset, width, height, key, url, mime_type, size_bytes, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (let assetId = 1; assetId <= 15_000; assetId += 1) {
    for (const v of VARIANT_PRESETS) {
      insertVariant.run(
        assetId,
        v.preset,
        v.width,
        v.height,
        `uploads/asset-${assetId}-${v.preset}.webp`,
        `/blob/uploads/asset-${assetId}-${v.preset}.webp`,
        v.mime,
        v.size,
        nowIso,
      );
    }
  }

  // 60,000 media_references (entries/moments/friends/users)
  const insertRef = db.prepare(
    `INSERT INTO media_references (media_key, ref_kind, ref_id, ref_label) VALUES (?, ?, ?, ?)`,
  );
  const kinds = ["entry", "moment", "friend"] as const;
  for (let i = 1; i <= 60_000; i += 1) {
    const assetId = ((i - 1) % 20_000) + 1;
    const kindIdx = Math.floor((i - 1) / 20_000);
    insertRef.run(
      `uploads/asset-${assetId}.webp`,
      kinds[kindIdx]!,
      (i % 10_000) + 1,
      `${kinds[kindIdx]}:${i}`,
    );
  }

  // 20,000 entry_stats summing >= 12,000,000 PV with ~1.4 KB reused HLL template
  const hllTemplate = buildHllTemplateBase64();
  const insertStats = db.prepare(
    `INSERT INTO entry_stats (entry_id, pv, hll_data, updated_at) VALUES (?, ?, ?, ?)`,
  );
  for (let entryId = 1; entryId <= 20_000; entryId += 1) {
    const pv =
      entryId <= 10
        ? 450_000 - entryId * 15_000
        : entryId <= 100
          ? 30_000 - entryId * 150
          : Math.max(250, Math.floor(150_000 / Math.sqrt(entryId)) - 500);
    insertStats.run(entryId, pv, hllTemplate, nowIso);
  }

  // 100,000 analytics_buckets:
  //   60,000 expired tier-0 (FINE_5M)
  //   25,000 tier-1 (HOURLY_1H)
  //   15,000 tier-2 (DAILY_1D)
  // Sum of counts >= 15,000,000 visits
  const insertBucket = db.prepare(
    `INSERT INTO analytics_buckets (tier, dimension, bucket_ts, metric, dim_key, count)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  const expiredBase = Math.floor((nowSec - 45 * 86400) / 300) * 300;
  for (let i = 0; i < 60_000; i += 1) {
    const dim = i % 4;
    const bucketTs = expiredBase - Math.floor(i / 200) * 300;
    const metric = i % 2;
    const dimKey =
      dim === 1
        ? `/posts/dirty-${i}%20<x>`
        : dim === 3
          ? `203.0.113.${i % 256}`
          : dim === 2
            ? i % 3 === 0
              ? "US"
              : "CN"
            : "";
    insertBucket.run(0, dim, bucketTs, metric, `${dimKey}#${i}`, 120 + (i % 80));
  }

  const hourlyBase = Math.floor((nowSec - 10 * 86400) / 3600) * 3600;
  for (let i = 0; i < 25_000; i += 1) {
    const dim = i % 4;
    const bucketTs = hourlyBase - Math.floor(i / 100) * 3600;
    insertBucket.run(1, dim, bucketTs, i % 2, `h-${dim}-${i}`, 180 + (i % 90));
  }

  const dailyBase = Math.floor((nowSec - 2 * 86400) / 86400) * 86400;
  for (let i = 0; i < 15_000; i += 1) {
    const dim = i % 4;
    const bucketTs = dailyBase - Math.floor(i / 100) * 86400;
    insertBucket.run(2, dim, bucketTs, i % 2, `d-${dim}-${i}`, 220 + (i % 100));
  }
}
