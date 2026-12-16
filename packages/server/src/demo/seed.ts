import { resolveModuleStates, SETTING_KEYS } from "@openrin/core";
import { prepInsert } from "@openrin/db";
import { renderMarkdownEdgeFallback } from "@openrin/markdown/edge";
import { generateOpaqueToken, hashPassword } from "../crypto.ts";
import type { RinEnv } from "../env.ts";
import { prepareSyncEntryFtsStatements } from "../fts.ts";
import { invalidateCorsOriginsCache } from "../middleware/cors.ts";
import { invalidateFeatureStatesCache } from "../middleware/feature.ts";
import { invalidateMetaSettingCaches } from "../routes/meta.ts";
import { invalidateOAuthConfigCache } from "../routes/oauth.ts";
import { prepareSyncTagsStatements } from "../services/entry-writer.ts";
import { getDemoCredentials, isDemoMode } from "./config.ts";
import { DEMO_ENTRIES, DEMO_FRIENDS, DEMO_MOMENTS, DEMO_SITE_CONFIG } from "./data.ts";

const seededDbs = new WeakSet<D1Database>();
const seedingInFlight = new WeakMap<D1Database, Promise<boolean>>();

const RESET_TABLES_IN_ORDER = [
  "entries_fts",
  "comments",
  "entry_tags",
  "entry_translations",
  "entry_stats",
  "entries",
  "tags",
  "moments",
  "friends",
  "media_variants",
  "media_assets",
  "analytics_buckets",
  "sessions",
  "api_tokens",
  "oauth_accounts",
  "users",
  "site_settings",
] as const;

function daysAgoIso(daysAgo: number): string {
  return new Date(Date.now() - daysAgo * 86_400_000).toISOString();
}

async function readCurrentEpoch(db: D1Database): Promise<number> {
  try {
    const row = await db
      .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
      .bind(SETTING_KEYS.CACHE_EPOCH)
      .first<{ value_json?: string }>();
    const parsed = row?.value_json ? Number(JSON.parse(row.value_json)) : 0;
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  } catch {
    return 0;
  }
}

export async function resetDemoDatabase(
  db: D1Database,
  env: RinEnv,
): Promise<{ cacheEpoch: number }> {
  const creds = getDemoCredentials(env);
  const prevEpoch = await readCurrentEpoch(db);
  const nextEpoch = Math.max(1, prevEpoch + 1);
  const nowIso = new Date().toISOString();
  const passwordHash = await hashPassword(creds.password);
  const signingSecret =
    env.JWT_SECRET && env.JWT_SECRET.length >= 16 ? env.JWT_SECRET : generateOpaqueToken(32);

  await db.batch(RESET_TABLES_IN_ORDER.map((table) => db.prepare(`DELETE FROM ${table}`)));

  const userRes = await db
    .prepare(
      "INSERT INTO users (username, display_name, email, avatar_url, password_hash, role, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'admin', 'active', ?, ?) RETURNING id",
    )
    .bind(
      creds.username,
      "Rin Demo",
      null,
      DEMO_SITE_CONFIG.siteAvatar,
      passwordHash,
      nowIso,
      nowIso,
    )
    .all<{ id: number }>();

  const authorId = userRes.results?.[0]?.id;
  if (!authorId) {
    throw new Error("Failed to seed demo admin user");
  }

  const footerHtml = renderMarkdownEdgeFallback(DEMO_SITE_CONFIG.siteFooterMd).renderedHtml;
  const settingsRows: Array<[string, unknown, number]> = [
    [SETTING_KEYS.SITE_INITIALIZED, true, 1],
    [SETTING_KEYS.SITE_NAME, DEMO_SITE_CONFIG.siteName, 1],
    [SETTING_KEYS.SITE_DESCRIPTION, DEMO_SITE_CONFIG.siteDescription, 1],
    [SETTING_KEYS.SITE_AVATAR, DEMO_SITE_CONFIG.siteAvatar, 1],
    [SETTING_KEYS.SITE_FAVICON, DEMO_SITE_CONFIG.siteFavicon, 1],
    [SETTING_KEYS.SITE_FOOTER, { footerMd: DEMO_SITE_CONFIG.siteFooterMd, footerHtml }, 1],
    [SETTING_KEYS.SITE_PAGE_SIZE, 10, 1],
    [SETTING_KEYS.THEME_ACTIVE, DEMO_SITE_CONFIG.activeThemeId, 1],
    [
      `${SETTING_KEYS.THEME_SETTINGS_PREFIX}${DEMO_SITE_CONFIG.activeThemeId}`,
      DEMO_SITE_CONFIG.themeSettings,
      1,
    ],
    [SETTING_KEYS.I18N_CONFIG, DEMO_SITE_CONFIG.i18n, 1],
    [SETTING_KEYS.MODULES_STATES, resolveModuleStates(), 1],
    [SETTING_KEYS.CACHE_EPOCH, nextEpoch, 1],
    [SETTING_KEYS.AUTH_SIGNING_SECRET, signingSecret, 0],
  ];

  await db.batch(
    settingsRows.map(([key, value, isPublic]) =>
      prepInsert(db, "site_settings", {
        key,
        value_json: JSON.stringify(value),
        is_public: isPublic,
        updated_at: nowIso,
      }),
    ),
  );

  let welcomeEntryId: number | null = null;
  for (const entry of DEMO_ENTRIES) {
    const publishedAt = daysAgoIso(entry.daysAgo);
    const inserted = await db
      .prepare(
        "INSERT INTO entries (slug, type, status, author_id, cover_image, pinned, listed, published_at, created_at, updated_at) VALUES (?, ?, 'published', ?, NULL, ?, ?, ?, ?, ?) RETURNING id",
      )
      .bind(
        entry.slug,
        entry.type,
        authorId,
        entry.pinned ? 1 : 0,
        entry.listed ? 1 : 0,
        publishedAt,
        publishedAt,
        publishedAt,
      )
      .all<{ id: number }>();

    const entryId = inserted.results?.[0]?.id;
    if (!entryId) continue;
    if (entry.slug === "welcome-to-rin") {
      welcomeEntryId = entryId;
    }

    const compiled = entry.translations.map((tr) => ({
      ...tr,
      compiled: renderMarkdownEdgeFallback(tr.contentMd),
    }));

    const entryStmts: D1PreparedStatement[] = [
      ...compiled.map((item, idx) =>
        prepInsert(db, "entry_translations", {
          entry_id: entryId,
          locale: item.locale,
          title: item.title,
          summary: item.summary,
          content_md: item.contentMd,
          rendered_html: item.compiled.renderedHtml,
          toc_json: JSON.stringify(item.compiled.toc),
          features_json: JSON.stringify(item.compiled.features),
          render_version: item.compiled.renderVersion,
          render_mode: item.compiled.renderMode,
          plain_text: item.compiled.plainText,
          sort_order: idx,
          updated_at: publishedAt,
        }),
      ),
      ...prepareSyncTagsStatements(db, entryId, entry.tags, {
        replace: false,
        nowIso: publishedAt,
      }),
      ...prepareSyncEntryFtsStatements(
        db,
        entryId,
        "published",
        compiled.map((item) => ({
          locale: item.locale,
          title: item.title,
          summary: item.summary,
          plainText: item.compiled.plainText,
        })),
        { skipDelete: true },
      ),
      prepInsert(db, "entry_stats", {
        entry_id: entryId,
        pv: entry.pv,
        hll_data: "",
        updated_at: nowIso,
      }),
    ];

    await db.batch(entryStmts);
  }

  const momentStmts = DEMO_MOMENTS.map((moment) => {
    const ts = daysAgoIso(moment.daysAgo);
    const zhCompiled = renderMarkdownEdgeFallback(moment.contentMd);
    const enCompiled = renderMarkdownEdgeFallback(moment.enContentMd);
    const translations = {
      en: { contentMd: moment.enContentMd, renderedHtml: enCompiled.renderedHtml },
    };
    return prepInsert(db, "moments", {
      author_id: authorId,
      content_md: moment.contentMd,
      rendered_html: zhCompiled.renderedHtml,
      media_json: "[]",
      translations_json: JSON.stringify(translations),
      created_at: ts,
      updated_at: ts,
    });
  });

  const friendStmts = DEMO_FRIENDS.map((friend) =>
    prepInsert(db, "friends", {
      name: friend.name,
      description: friend.description,
      avatar_url: friend.avatarUrl,
      site_url: friend.siteUrl,
      rss_url: null,
      user_id: null,
      status: "approved",
      health_status: "healthy",
      last_checked_at: nowIso,
      sort_order: friend.sortOrder,
      created_at: nowIso,
      updated_at: nowIso,
    }),
  );

  await db.batch([...momentStmts, ...friendStmts]);

  if (welcomeEntryId) {
    const c1 = await db
      .prepare(
        "INSERT INTO comments (entry_id, user_id, parent_id, guest_name, guest_email, guest_website, content, status, created_at, updated_at) VALUES (?, NULL, NULL, ?, '', ?, ?, 'approved', ?, ?) RETURNING id",
      )
      .bind(
        welcomeEntryId,
        "Visitor",
        "https://openrin.org",
        "界面很清爽，准备在 Cloudflare Workers 上部署一个试试！",
        daysAgoIso(1),
        daysAgoIso(1),
      )
      .all<{ id: number }>();

    const parentId = c1.results?.[0]?.id ?? null;
    if (parentId) {
      await db
        .prepare(
          "INSERT INTO comments (entry_id, user_id, parent_id, guest_name, guest_email, guest_website, content, status, created_at, updated_at) VALUES (?, ?, ?, '', '', '', ?, 'approved', ?, ?)",
        )
        .bind(
          welcomeEntryId,
          authorId,
          parentId,
          "欢迎试用！只需 Worker + D1 免费版即可一键部署。",
          nowIso,
          nowIso,
        )
        .run();
    }
  }

  invalidateFeatureStatesCache(db);
  invalidateCorsOriginsCache();
  invalidateMetaSettingCaches(db);
  invalidateOAuthConfigCache(db);
  seededDbs.add(db);

  return { cacheEpoch: nextEpoch };
}

export async function ensureDemoSeeded(db: D1Database, env: RinEnv): Promise<boolean> {
  if (!isDemoMode(env) || seededDbs.has(db)) {
    return false;
  }
  const existingTask = seedingInFlight.get(db);
  if (existingTask) {
    return existingTask;
  }

  const task = (async () => {
    try {
      const row = await db
        .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
        .bind(SETTING_KEYS.SITE_INITIALIZED)
        .first<{ value_json?: string }>();
      if (row?.value_json === "true") {
        seededDbs.add(db);
        return false;
      }
      await resetDemoDatabase(db, env);
      return true;
    } finally {
      seedingInFlight.delete(db);
    }
  })();

  seedingInFlight.set(db, task);
  return task;
}

export { getDemoCredentials, getDemoInfo, isDemoMode } from "./config.ts";
