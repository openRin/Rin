/// <reference types="bun" />
import type { Database } from "bun:sqlite";
import { createPrng } from "./harness.ts";

const LOCALES = ["zh-CN", "en", "zh-TW", "ja"] as const;
const HEAVY_BODY_36KB =
  `${"<p>Edge SQLite D1 stress payload — 边缘缓存架构与索引性能基准测试 100%_edge_cache. ".repeat(14)}\n</p>`.repeat(
    28,
  );
const HEAVY_MD_32KB =
  `## Edge Architecture\n\n${"Edge SQLite D1 stress markdown paragraph with 边缘缓存架构 and 100%_edge_cache tokens. ".repeat(10)}\n\n`.repeat(
    30,
  );
const SECRET_BLOB_16KB = JSON.stringify({
  secret: "x".repeat(16_000),
  kind: "private-stress-blob",
});

export const SEARCH_CJK_TOKEN = "边缘缓存架构";
export const SEARCH_WILDCARD_TOKEN = "100%_edge_cache";
export const SEARCH_LEAK_SENTINEL = "SECRET_LEAK_GUARD_TOKEN";

function isoAt(baseSec: number, offsetSec: number): string {
  return new Date((baseSec + offsetSec) * 1000).toISOString();
}

export function seedSystemAndUsers(db: Database, nowSec: number): void {
  const rng = createPrng(0x1001);
  const nowIso = isoAt(nowSec, 0);

  const insertUser = db.prepare(
    `INSERT INTO users (id, username, display_name, email, avatar_url, password_hash, role, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (let i = 1; i <= 2000; i += 1) {
    const avatar = i % 3 === 0 ? null : `/blob/uploads/avatar-${(i % 200) + 1}.webp`;
    insertUser.run(
      i,
      `user_${i}`,
      i === 1 ? "Admin" : `User ${i}`,
      `user${i}@example.invalid`,
      avatar,
      i <= 5 ? "scrypt$1024$8$1$stress" : null,
      i === 1 ? "admin" : i <= 20 ? "editor" : "member",
      i % 50 === 0 ? "banned" : "active",
      isoAt(nowSec, -i * 3600),
      nowIso,
    );
  }

  const insertSession = db.prepare(
    `INSERT INTO sessions (id, user_id, token_hash, refresh_token_hash, mode, user_agent, ip_address, expires_at, revoked_at, created_at)
     VALUES (?, ?, ?, ?, 'cookie', ?, ?, ?, ?, ?)`,
  );
  for (let i = 1; i <= 20_000; i += 1) {
    const expired = i <= 16_000;
    insertSession.run(
      `sess_${i}`,
      (i % 2000) + 1,
      `tok_hash_${i}`,
      i % 2 === 0 ? `ref_hash_${i}` : null,
      "StressAgent/1.0",
      `198.51.100.${i % 255}`,
      isoAt(nowSec, expired ? -86400 * rng.int(1, 180) : 86400 * rng.int(1, 30)),
      expired && i % 4 === 0 ? isoAt(nowSec, -3600) : null,
      isoAt(nowSec, -86400 * rng.int(1, 200)),
    );
  }

  const insertToken = db.prepare(
    `INSERT INTO api_tokens (id, user_id, name, token_hash, prefix, scopes_json, last_used_at, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, '["read","write"]', ?, ?, ?)`,
  );
  for (let i = 1; i <= 2000; i += 1) {
    insertToken.run(
      i,
      (i % 2000) + 1,
      `Token ${i}`,
      `api_hash_${i}`,
      `rin_${String(i).padStart(4, "0")}`,
      i % 3 === 0 ? null : isoAt(nowSec, -i * 60),
      isoAt(nowSec, 86400 * 90),
      isoAt(nowSec, -86400 * 30),
    );
  }

  const insertSetting = db.prepare(
    `INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, ?, ?)`,
  );
  insertSetting.run(
    "i18n.config",
    JSON.stringify({
      defaultLocale: "zh-CN",
      enabledLocales: ["zh-CN", "en", "zh-TW", "ja"],
      showUntranslatedInList: false,
    }),
    1,
    nowIso,
  );
  insertSetting.run("cache.epoch", "42", 1, nowIso);
  insertSetting.run(
    "entries.config",
    JSON.stringify({ postPermalinkFormat: "/posts/:slug" }),
    1,
    nowIso,
  );
  insertSetting.run(
    "site.config",
    JSON.stringify({
      siteName: "Rin Stress Bench",
      siteAvatar: "/blob/uploads/avatar-1.webp",
      siteFavicon: "/blob/uploads/avatar-2.webp",
      pageSize: 10,
    }),
    1,
    nowIso,
  );
  insertSetting.run(
    "friends.notice",
    JSON.stringify({ noticeHtml: "<p>Stress friends notice</p>" }),
    1,
    nowIso,
  );
  insertSetting.run("r2.cache", JSON.stringify({ enabled: true, maxAgeSeconds: 300 }), 0, nowIso);
  insertSetting.run(
    "modules.states",
    JSON.stringify({ moments: true, categories: true, tags: true, friends: true }),
    1,
    nowIso,
  );
  for (let i = 8; i <= 500; i += 1) {
    const isLargePrivate = i <= 257;
    insertSetting.run(
      isLargePrivate ? `secret.blob.${i}` : `cfg.public.${i}`,
      isLargePrivate ? SECRET_BLOB_16KB : JSON.stringify({ idx: i, ok: true }),
      isLargePrivate ? 0 : 1,
      nowIso,
    );
  }

  const insertKv = db.prepare(
    `INSERT INTO plugin_kv (plugin_id, key, value_json, updated_at) VALUES (?, ?, ?, ?)`,
  );
  const plugins = ["entries", "comments", "friends", "media", "analytics", "r2-mirror", "search"];
  for (let i = 1; i <= 5000; i += 1) {
    insertKv.run(
      plugins[i % plugins.length]!,
      `k_${i}`,
      JSON.stringify({ v: i, note: i % 10 === 0 ? "dirty_%\n_value" : "ok" }),
      nowIso,
    );
  }
}

export function seedCategoriesEntriesTagsRevisions(db: Database, nowSec: number): void {
  const rng = createPrng(0x2002);
  const nowIso = isoAt(nowSec, 0);

  // 200 categories in 4-level tree (10 L0 + 30 L1 + 60 L2 + 100 L3)
  const insertCategory = db.prepare(
    `INSERT INTO categories (id, slug, name, description, parent_id, sort_order, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (let id = 1; id <= 200; id += 1) {
    let parentId: number | null = null;
    if (id > 10 && id <= 40) parentId = ((id - 11) % 10) + 1;
    else if (id > 40 && id <= 100) parentId = ((id - 41) % 30) + 11;
    else if (id > 100) parentId = ((id - 101) % 60) + 41;
    insertCategory.run(
      id,
      id === 1 ? "mega-category" : `cat-${id}`,
      id === 1 ? "Mega Category" : `Category ${id}`,
      `Category level desc ${id}`,
      parentId,
      id,
      nowIso,
      nowIso,
    );
  }

  // 20,000 entries exact breakdown:
  //   1..50       pinned published listed posts (50)
  //   51..14000   published listed posts (13,950) => 14,000 total published listed posts
  //   14001..17000 drafts (3,000)
  //   17001..18500 archived (1,500)
  //   18501..19000 unlisted (500)
  //   19001..19300 scheduled future 2030 (300)
  //   19301..19500 password-protected (200)
  //   19501..20000 static pages (500)
  const insertEntry = db.prepare(
    `INSERT INTO entries (id, slug, type, status, author_id, cover_image, pinned, pinned_at, listed, category_id, password_hash, password_hint, published_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const futureBaseSec = Math.floor(Date.UTC(2030, 5, 1) / 1000);
  for (let id = 1; id <= 20_000; id += 1) {
    let type: "post" | "page" = "post";
    let status: "published" | "draft" | "archived" = "published";
    let listed = 1;
    let pinned = 0;
    let pinnedAt: string | null = null;
    let passwordHash: string | null = null;
    let passwordHint: string | null = null;
    let publishedAt: string | null = isoAt(nowSec, -id * 600);
    let categoryId: number | null = id % 10 === 0 ? null : id <= 4500 ? 1 : ((id - 1) % 199) + 2;

    if (id <= 50) {
      pinned = 1;
      pinnedAt = isoAt(nowSec, -id * 60);
    } else if (id > 14_000 && id <= 17_000) {
      status = "draft";
      publishedAt = null;
    } else if (id > 17_000 && id <= 18_500) {
      status = "archived";
    } else if (id > 18_500 && id <= 19_000) {
      listed = 0;
    } else if (id > 19_000 && id <= 19_300) {
      publishedAt = isoAt(futureBaseSec, id * 3600);
    } else if (id > 19_300 && id <= 19_500) {
      passwordHash = "scrypt$1024$8$1$locked";
      passwordHint = `Hint for entry ${id}`;
    } else if (id > 19_500) {
      type = "page";
      categoryId = null;
    }

    const updatedAt = isoAt(nowSec, -id * 300);
    const createdAt = isoAt(nowSec, -id * 900);
    insertEntry.run(
      id,
      id === 1 ? "viral-post-1" : type === "page" ? `page-${id}` : `post-${id}`,
      type,
      status,
      (id % 50) + 1,
      id % 2 === 0 ? `/blob/uploads/asset-${(id % 5000) + 1}.webp` : null,
      pinned,
      pinnedAt,
      listed,
      categoryId,
      passwordHash,
      passwordHint,
      publishedAt,
      createdAt,
      updatedAt,
    );
  }

  // 35,000 entry_translations across 4 locales:
  //   1..1000     => 4 locales (4,000)
  //   1001..4000  => 3 locales (9,000)
  //   4001..10000 => 2 locales (12,000)
  //   10001..20000 => 1 locale (10,000 fallback-only)
  const insertTr = db.prepare(
    `INSERT INTO entry_translations (entry_id, locale, title, summary, ai_summary, content_md, rendered_html, toc_json, features_json, render_version, render_mode, plain_text, sort_order, updated_at)
     VALUES (?, ?, ?, ?, NULL, ?, ?, '[]', '{"hasCode":false,"hasMath":false,"hasMermaid":false,"hasImages":false}', ?, 'edge-fallback', ?, ?, ?)`,
  );
  let heavyCount = 0;
  for (let entryId = 1; entryId <= 20_000; entryId += 1) {
    const localeCount = entryId <= 1000 ? 4 : entryId <= 4000 ? 3 : entryId <= 10_000 ? 2 : 1;
    const isSecret = entryId > 19_000 && entryId <= 19_500;
    const hasCjkToken = entryId <= 200;
    const hasWildcard = entryId >= 100 && entryId <= 180;
    const isStale = entryId % 40 === 0;

    for (let li = 0; li < localeCount; li += 1) {
      const locale = LOCALES[li]!;
      const makeHeavy = entryId <= 13 && heavyCount < 50;
      if (makeHeavy) heavyCount += 1;

      const title = isSecret
        ? `${SEARCH_LEAK_SENTINEL} Restricted ${entryId}`
        : hasWildcard && li === 0
          ? `Perf ${SEARCH_WILDCARD_TOKEN} Post ${entryId}`
          : locale === "zh-CN" || locale === "zh-TW"
            ? `${hasCjkToken ? SEARCH_CJK_TOKEN : "文章"} 标题 #${entryId} (${locale})`
            : `Stress Article #${entryId} (${locale})`;
      const summary = `Summary for entry ${entryId} in ${locale}`;
      const contentMd = makeHeavy ? HEAVY_MD_32KB : `Body for entry ${entryId} in ${locale}.`;
      const renderedHtml = makeHeavy
        ? `<article data-loc="${locale}">${HEAVY_BODY_36KB}</article>`
        : `<p>${title} — body ${entryId}</p>`;
      const plainText = isSecret
        ? `${SEARCH_LEAK_SENTINEL} private content ${entryId}`
        : hasCjkToken
          ? `${SEARCH_CJK_TOKEN} Cloudflare D1 FTS5 benchmark entry ${entryId} ${hasWildcard ? SEARCH_WILDCARD_TOKEN : ""}`
          : `Benchmark text for entry ${entryId} ${locale} ${hasWildcard ? SEARCH_WILDCARD_TOKEN : ""}`;

      insertTr.run(
        entryId,
        locale,
        title,
        summary,
        contentMd,
        renderedHtml,
        isStale ? 1 : 2,
        plainText,
        li,
        nowIso,
      );
    }
  }

  // 2,000 tags: 1..50 mega-tags, 51..1500 long-tail, 1501..2000 orphan (0 posts)
  const insertTag = db.prepare(`INSERT INTO tags (id, slug, name, created_at) VALUES (?, ?, ?, ?)`);
  for (let id = 1; id <= 2000; id += 1) {
    const slug = id <= 50 ? `mega-tag-${id}` : id <= 1500 ? `tag-${id}` : `orphan-tag-${id}`;
    insertTag.run(id, slug, id <= 50 ? `Mega Tag ${id}` : `Tag ${id}`, nowIso);
  }

  // 200,000 exact unique entry_tags (Zipfian over tags 1..1500; 1501..2000 strictly orphan)
  const insertEntryTag = db.prepare(
    `INSERT INTO entry_tags (entry_id, tag_id, created_at) VALUES (?, ?, ?)`,
  );
  const usedTags = new Set<number>();
  for (let entryId = 1; entryId <= 20_000; entryId += 1) {
    usedTags.clear();
    // Guarantee mega-tag-1 covers heavy volume of published listed posts
    if (entryId <= 8000) usedTags.add(1);
    while (usedTags.size < 10) {
      const candidate = rng.zipf(1500, 1.15) + 1;
      usedTags.add(candidate);
    }
    for (const tagId of usedTags) {
      insertEntryTag.run(entryId, tagId, nowIso);
    }
  }

  // 40,000 entry_revisions: 50 hot entries x 320 = 16,000 + 8,000 entries x 3 = 24,000
  const insertRev = db.prepare(
    `INSERT INTO entry_revisions (entry_id, locale, title, summary, content_md, author_id, reason, created_at)
     VALUES (?, ?, ?, '', ?, ?, 'save', ?)`,
  );
  for (let entryId = 1; entryId <= 50; entryId += 1) {
    for (let r = 0; r < 320; r += 1) {
      insertRev.run(
        entryId,
        LOCALES[r % 4]!,
        `Rev ${r} for ${entryId}`,
        `Revision content ${r} for hot entry ${entryId}`,
        (r % 20) + 1,
        isoAt(nowSec, -(r + 1) * 600),
      );
    }
  }
  for (let entryId = 51; entryId <= 8050; entryId += 1) {
    for (let r = 0; r < 3; r += 1) {
      insertRev.run(
        entryId,
        LOCALES[r % 2]!,
        `Rev ${r} for ${entryId}`,
        `Revision body ${r}`,
        (entryId % 50) + 1,
        isoAt(nowSec, -(entryId * 10 + r * 60)),
      );
    }
  }
}
