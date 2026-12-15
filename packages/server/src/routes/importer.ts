import { vValidator } from "@hono/valibot-validator";
import {
  type EntryStatus,
  type EntryType,
  ImportMarkdownSchema,
  type ImportResultDTO,
  ImportRinV0Schema,
  ImportWordPressSchema,
  type SupportedLocale,
} from "@rin/contracts";
import { bumpCacheEpoch, DirectDataProvider } from "@rin/core";
import {
  comments,
  entries,
  entryTags,
  entryTranslations,
  friends,
  moments,
  type RinDatabase,
  tags,
} from "@rin/db";
import {
  detectFeatures,
  extractPlainText,
  injectHeadingIdsAndExtractToc,
  RENDER_VERSION,
  renderMarkdownEdgeFallback,
  sanitizeRenderedHtml,
} from "@rin/markdown/edge";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import type { ServerEnv } from "../env.ts";
import { errorPayload } from "../errors.ts";
import { syncEntryFts } from "../fts.ts";
import { requirePermission } from "../middleware/auth.ts";
import { requireFeature } from "../middleware/feature.ts";

function slugify(raw: string, fallbackPrefix = "imported"): string {
  const clean = raw
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}-]+/gu, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return clean || `${fallbackPrefix}-${Date.now()}`;
}

function unquoteYaml(val: string): string {
  const trimmed = val.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

interface ParsedMarkdownFrontmatter {
  title?: string;
  slug?: string;
  summary?: string;
  date?: string;
  status?: EntryStatus;
  type?: EntryType;
  coverImage?: string;
  tags: string[];
  body: string;
}

function parseMarkdownFrontmatter(raw: string): ParsedMarkdownFrontmatter {
  const normalized = raw.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) {
    return { tags: [], body: normalized };
  }

  const endIdx = normalized.indexOf("\n---\n", 4);
  if (endIdx < 0) {
    return { tags: [], body: normalized };
  }

  const header = normalized.slice(4, endIdx);
  const body = normalized.slice(endIdx + 5).trimStart();
  const result: ParsedMarkdownFrontmatter = { tags: [], body };

  let readingTagList = false;
  for (const line of header.split("\n")) {
    if (readingTagList && /^\s*-\s+/.test(line)) {
      result.tags.push(unquoteYaml(line.replace(/^\s*-\s+/, "")));
      continue;
    }
    readingTagList = false;

    const colonIdx = line.indexOf(":");
    if (colonIdx <= 0) continue;
    const key = line.slice(0, colonIdx).trim().toLowerCase();
    const rawVal = line.slice(colonIdx + 1).trim();

    if (key === "tags") {
      if (!rawVal) {
        readingTagList = true;
      } else if (rawVal.startsWith("[") && rawVal.endsWith("]")) {
        for (const part of rawVal.slice(1, -1).split(",")) {
          const item = unquoteYaml(part);
          if (item) result.tags.push(item);
        }
      } else {
        for (const part of rawVal.split(",")) {
          const item = unquoteYaml(part);
          if (item) result.tags.push(item);
        }
      }
      continue;
    }

    const val = unquoteYaml(rawVal);
    if (key === "title") result.title = val;
    else if (key === "slug") result.slug = val;
    else if (key === "summary" || key === "description" || key === "excerpt") result.summary = val;
    else if (key === "date" || key === "published" || key === "publishedat") result.date = val;
    else if (key === "cover" || key === "coverimage" || key === "avatar") result.coverImage = val;
    else if (key === "status" && (val === "draft" || val === "published" || val === "archived")) {
      result.status = val;
    } else if (key === "type" && (val === "post" || val === "page")) {
      result.type = val;
    }
  }

  return result;
}

async function syncTags(db: RinDatabase, entryId: number, rawTags: readonly string[]) {
  const unique = [...new Set(rawTags.map((t) => t.trim()).filter(Boolean))];
  for (const name of unique) {
    const tagSlug = slugify(name, "tag");
    let tagRow = (await db.select().from(tags).where(eq(tags.slug, tagSlug)).limit(1))[0];
    if (!tagRow) {
      const inserted = await db
        .insert(tags)
        .values({ slug: tagSlug, name })
        .onConflictDoNothing()
        .returning();
      tagRow =
        inserted[0] ?? (await db.select().from(tags).where(eq(tags.slug, tagSlug)).limit(1))[0];
    }
    if (tagRow) {
      await db.insert(entryTags).values({ entryId, tagId: tagRow.id }).onConflictDoNothing();
    }
  }
}

async function insertImportedEntry(params: {
  db: RinDatabase;
  d1: D1Database;
  authorId: number;
  locale: SupportedLocale;
  slug: string;
  title: string;
  summary: string;
  contentMd: string;
  rawHtml?: string;
  type: EntryType;
  status: EntryStatus;
  publishedAt: string | null;
  coverImage: string | null;
  tags: string[];
}): Promise<"imported" | "skipped"> {
  const existing = await params.db
    .select({ id: entries.id })
    .from(entries)
    .where(eq(entries.slug, params.slug))
    .limit(1);
  if (existing[0]) {
    return "skipped";
  }

  const nowIso = new Date().toISOString();
  const compiled = params.rawHtml
    ? (() => {
        const clean = sanitizeRenderedHtml(params.rawHtml);
        const { html, toc } = injectHeadingIdsAndExtractToc(clean);
        const plainText = extractPlainText(html);
        return {
          renderedHtml: html,
          toc,
          features: detectFeatures(params.contentMd, html),
          plainText,
          renderVersion: RENDER_VERSION,
          renderMode: "edge-fallback" as const,
        };
      })()
    : renderMarkdownEdgeFallback(params.contentMd);

  const inserted = await params.db
    .insert(entries)
    .values({
      slug: params.slug,
      type: params.type,
      status: params.status,
      authorId: params.authorId,
      coverImage: params.coverImage,
      pinned: false,
      listed: true,
      publishedAt:
        params.status === "published" ? (params.publishedAt ?? nowIso) : params.publishedAt,
      createdAt: params.publishedAt ?? nowIso,
      updatedAt: nowIso,
    })
    .returning();

  const entryRow = inserted[0];
  if (!entryRow) {
    return "skipped";
  }

  await params.db.insert(entryTranslations).values({
    entryId: entryRow.id,
    locale: params.locale,
    title: params.title,
    summary: params.summary || compiled.plainText.slice(0, 160),
    aiSummary: null,
    contentMd: params.contentMd,
    renderedHtml: compiled.renderedHtml,
    tocJson: JSON.stringify(compiled.toc),
    featuresJson: JSON.stringify(compiled.features),
    renderVersion: compiled.renderVersion,
    renderMode: compiled.renderMode,
    plainText: compiled.plainText,
    updatedAt: nowIso,
  });

  await syncTags(params.db, entryRow.id, params.tags);
  await syncEntryFts(params.d1, entryRow.id, params.status, [
    {
      locale: params.locale,
      title: params.title,
      summary: params.summary,
      plainText: compiled.plainText,
    },
  ]);

  return "imported";
}

function unwrapCdata(raw: string): string {
  return raw
    .replace(/^<!\[CDATA\[/, "")
    .replace(/\]\]>$/, "")
    .trim();
}

function extractXmlTag(block: string, tagName: string): string {
  const escaped = tagName.replace(/:/g, "\\:");
  const re = new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>`, "i");
  const match = block.match(re);
  return match?.[1] ? unwrapCdata(match[1]) : "";
}

function extractWxrTags(block: string): string[] {
  const results: string[] = [];
  const re = /<category[^>]*domain="post_tag"[^>]*>([\s\S]*?)<\/category>/gi;
  let match = re.exec(block);
  while (match) {
    if (match[1]) {
      const name = unwrapCdata(match[1]);
      if (name) results.push(name);
    }
    match = re.exec(block);
  }
  return results;
}

function toIsoDate(raw: string): string | null {
  if (!raw || raw.startsWith("0000-00-00")) return null;
  const normalized = raw.includes("T") ? raw : `${raw.replace(" ", "T")}Z`;
  const parsed = new Date(normalized);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

export function createImporterRoutes() {
  const app = new Hono<ServerEnv>();
  app.use("*", requirePermission("site:manage"));
  app.use("*", requireFeature("importer"));

  app.post(
    "/markdown",
    vValidator("json", ImportMarkdownSchema, (result, c) => {
      if (!result.success) {
        return c.json(
          errorPayload("VALIDATION_ERROR", "Invalid markdown import payload", result.issues),
          400,
        );
      }
    }),
    async (c) => {
      const user = c.get("user")!;
      const db = c.get("db");
      const site = await new DirectDataProvider(db).getSiteContext();
      const input = c.req.valid("json");

      const stats: ImportResultDTO = {
        importedEntries: 0,
        importedMoments: 0,
        importedFriends: 0,
        importedComments: 0,
        skipped: 0,
        errors: [],
      };

      for (let i = 0; i < input.items.length; i += 1) {
        const item = input.items[i]!;
        try {
          const parsed = parseMarkdownFrontmatter(item.content);
          const fallbackBase = item.filename
            ? item.filename.replace(/\.[^.]+$/, "")
            : `markdown-${i + 1}`;
          const title = parsed.title || fallbackBase;
          const entrySlug = slugify(parsed.slug || fallbackBase);
          const outcome = await insertImportedEntry({
            db,
            d1: c.get("rawDb"),
            authorId: user.id,
            locale: item.locale ?? site.i18n.defaultLocale,
            slug: entrySlug,
            title,
            summary: parsed.summary ?? "",
            contentMd: parsed.body,
            type: parsed.type ?? item.type ?? "post",
            status: parsed.status ?? "published",
            publishedAt: parsed.date ? toIsoDate(parsed.date) : null,
            coverImage: parsed.coverImage ?? null,
            tags: parsed.tags,
          });
          if (outcome === "imported") stats.importedEntries += 1;
          else stats.skipped += 1;
        } catch (err) {
          stats.errors.push(
            `${item.filename ?? `item #${i + 1}`}: ${err instanceof Error ? err.message : "import error"}`,
          );
        }
      }

      if (stats.importedEntries > 0) {
        await bumpCacheEpoch(db);
      }
      return c.json(stats);
    },
  );

  app.post(
    "/wordpress",
    vValidator("json", ImportWordPressSchema, (result, c) => {
      if (!result.success) {
        return c.json(
          errorPayload("VALIDATION_ERROR", "Invalid WordPress XML payload", result.issues),
          400,
        );
      }
    }),
    async (c) => {
      const user = c.get("user")!;
      const db = c.get("db");
      const site = await new DirectDataProvider(db).getSiteContext();
      const input = c.req.valid("json");
      const locale = input.locale ?? site.i18n.defaultLocale;

      const stats: ImportResultDTO = {
        importedEntries: 0,
        importedMoments: 0,
        importedFriends: 0,
        importedComments: 0,
        skipped: 0,
        errors: [],
      };

      const itemBlocks = [...input.xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)].map(
        (m) => m[1] ?? "",
      );
      for (let i = 0; i < itemBlocks.length; i += 1) {
        const block = itemBlocks[i]!;
        try {
          const postType = extractXmlTag(block, "wp:post_type") || "post";
          if (postType !== "post" && postType !== "page") {
            stats.skipped += 1;
            continue;
          }

          const title = extractXmlTag(block, "title") || `wp-post-${i + 1}`;
          const postName = extractXmlTag(block, "wp:post_name") || title;
          const contentHtml = extractXmlTag(block, "content:encoded");
          const excerpt = extractXmlTag(block, "excerpt:encoded");
          const wpStatus = extractXmlTag(block, "wp:status");
          const postDate =
            extractXmlTag(block, "wp:post_date_gmt") || extractXmlTag(block, "wp:post_date");
          const status: EntryStatus =
            wpStatus === "publish" ? "published" : wpStatus === "draft" ? "draft" : "archived";

          const outcome = await insertImportedEntry({
            db,
            d1: c.get("rawDb"),
            authorId: user.id,
            locale,
            slug: slugify(postName, "wp"),
            title,
            summary: excerpt,
            contentMd: extractPlainText(contentHtml),
            rawHtml: contentHtml,
            type: postType === "page" ? "page" : "post",
            status,
            publishedAt: toIsoDate(postDate),
            coverImage: null,
            tags: extractWxrTags(block),
          });
          if (outcome === "imported") stats.importedEntries += 1;
          else stats.skipped += 1;
        } catch (err) {
          stats.errors.push(
            `wp item #${i + 1}: ${err instanceof Error ? err.message : "import error"}`,
          );
        }
      }

      if (stats.importedEntries > 0) {
        await bumpCacheEpoch(db);
      }
      return c.json(stats);
    },
  );

  app.post(
    "/rin-v0",
    vValidator("json", ImportRinV0Schema, (result, c) => {
      if (!result.success) {
        return c.json(
          errorPayload("VALIDATION_ERROR", "Invalid Rin JSON payload", result.issues),
          400,
        );
      }
    }),
    async (c) => {
      const user = c.get("user")!;
      const db = c.get("db");
      const site = await new DirectDataProvider(db).getSiteContext();
      const input = c.req.valid("json");
      const locale = input.locale ?? site.i18n.defaultLocale;
      const rawData = input.data as {
        feeds?: Array<Record<string, unknown>>;
        friends?: Array<Record<string, unknown>>;
        moments?: Array<Record<string, unknown>>;
        comments?: Array<Record<string, unknown>>;
      };

      const stats: ImportResultDTO = {
        importedEntries: 0,
        importedMoments: 0,
        importedFriends: 0,
        importedComments: 0,
        skipped: 0,
        errors: [],
      };

      const feedIdToEntryId = new Map<number, number>();
      const feeds = Array.isArray(rawData.feeds) ? rawData.feeds : [];
      for (let i = 0; i < feeds.length; i += 1) {
        const f = feeds[i]!;
        try {
          const title =
            typeof f.title === "string" && f.title.trim() ? f.title.trim() : `Feed #${i + 1}`;
          const alias = typeof f.alias === "string" && f.alias.trim() ? f.alias.trim() : title;
          const slug = slugify(alias, "rin");
          const contentMd = typeof f.content === "string" ? f.content : "";
          const summary = typeof f.summary === "string" ? f.summary : "";
          const draft = Number(f.draft ?? 0) === 1;
          const listed = Number(f.listed ?? 1) === 1;
          const createdAt =
            typeof f.createdAt === "string" ? toIsoDate(f.createdAt) : new Date().toISOString();
          const avatar = typeof f.avatar === "string" && f.avatar ? f.avatar : null;
          const tagNames = Array.isArray(f.hashtags)
            ? f.hashtags.map((t) => String(t)).filter(Boolean)
            : [];

          const existing = await db
            .select({ id: entries.id })
            .from(entries)
            .where(eq(entries.slug, slug))
            .limit(1);
          if (existing[0]) {
            stats.skipped += 1;
            if (typeof f.id === "number") feedIdToEntryId.set(f.id, existing[0].id);
            continue;
          }

          const outcome = await insertImportedEntry({
            db,
            d1: c.get("rawDb"),
            authorId: user.id,
            locale,
            slug,
            title,
            summary,
            contentMd,
            type: listed ? "post" : "page",
            status: draft ? "draft" : "published",
            publishedAt: createdAt,
            coverImage: avatar,
            tags: tagNames,
          });
          if (outcome === "imported") {
            stats.importedEntries += 1;
            const createdRow = (
              await db
                .select({ id: entries.id })
                .from(entries)
                .where(eq(entries.slug, slug))
                .limit(1)
            )[0];
            if (createdRow && typeof f.id === "number") {
              feedIdToEntryId.set(f.id, createdRow.id);
            }
          } else {
            stats.skipped += 1;
          }
        } catch (err) {
          stats.errors.push(
            `feed #${i + 1}: ${err instanceof Error ? err.message : "import error"}`,
          );
        }
      }

      const legacyFriends = Array.isArray(rawData.friends) ? rawData.friends : [];
      for (const fr of legacyFriends) {
        try {
          const name = typeof fr.name === "string" ? fr.name.trim() : "";
          const siteUrl = typeof fr.url === "string" ? fr.url.trim() : "";
          const avatarUrl = typeof fr.avatar === "string" ? fr.avatar.trim() : "";
          if (!name || !siteUrl || !avatarUrl) {
            stats.skipped += 1;
            continue;
          }
          await db.insert(friends).values({
            name,
            description: typeof fr.desc === "string" ? fr.desc : "",
            avatarUrl,
            siteUrl,
            rssUrl: typeof fr.rss === "string" ? fr.rss : null,
            status: Number(fr.accepted ?? 1) === 1 ? "approved" : "pending",
            healthStatus: "unknown",
            sortOrder: Number(fr.sort_order ?? 0) || 0,
          });
          stats.importedFriends += 1;
        } catch {
          stats.skipped += 1;
        }
      }

      const legacyMoments = Array.isArray(rawData.moments) ? rawData.moments : [];
      for (const m of legacyMoments) {
        try {
          const contentMd = typeof m.content === "string" ? m.content.trim() : "";
          if (!contentMd) {
            stats.skipped += 1;
            continue;
          }
          const compiled = renderMarkdownEdgeFallback(contentMd);
          await db.insert(moments).values({
            authorId: user.id,
            contentMd,
            renderedHtml: compiled.renderedHtml,
            mediaJson: "[]",
          });
          stats.importedMoments += 1;
        } catch {
          stats.skipped += 1;
        }
      }

      const legacyComments = Array.isArray(rawData.comments) ? rawData.comments : [];
      for (const cm of legacyComments) {
        try {
          const legacyFeedId = Number(cm.feedId);
          const targetEntryId = feedIdToEntryId.get(legacyFeedId);
          const content = typeof cm.content === "string" ? cm.content.trim() : "";
          if (!targetEntryId || !content) {
            stats.skipped += 1;
            continue;
          }
          await db.insert(comments).values({
            entryId: targetEntryId,
            guestName: typeof cm.author === "string" && cm.author ? cm.author : "Imported Guest",
            content,
            status: "approved",
          });
          stats.importedComments += 1;
        } catch {
          stats.skipped += 1;
        }
      }

      await bumpCacheEpoch(db);
      return c.json(stats);
    },
  );

  return app;
}
