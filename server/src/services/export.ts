import { asc, eq } from "drizzle-orm";
import { strToU8, zipSync } from "fflate";
import { Hono } from "hono";
import type { AppContext } from "../core/hono-types";
import { comments, feedHashtags, feeds, friends, hashtags, moments, users } from "../db/schema";

const IMAGE_URL_RE = /!\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)|<img\b[^>]*\bsrc=["']([^"']+)["']/gi;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

function extractImageUrls(text: string): string[] {
  if (!text) return [];
  const urls: string[] = [];
  for (const match of text.matchAll(IMAGE_URL_RE)) {
    const raw = (match[1] ?? match[2] ?? "").trim();
    if (raw && !raw.startsWith("data:")) {
      urls.push(raw);
    }
  }
  return urls;
}

function toIsoString(value: Date | number | string | null | undefined): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "number") return new Date(value * 1000).toISOString();
  return String(value);
}

function extractBlobKey(url: string): string | null {
  try {
    const parsed = url.startsWith("/") ? new URL(url, "https://rin.local") : new URL(url);
    const match = parsed.pathname.match(/^\/(?:api\/)?blob\/(.+)$/);
    if (!match?.[1]) return null;
    return match[1]
      .split("/")
      .map((s) => decodeURIComponent(s))
      .join("/");
  } catch {
    return null;
  }
}

export function ExportService(): Hono {
  const app = new Hono();

  app.get("/", async (c: AppContext) => {
    if (!c.get("admin")) {
      return c.json({ error: "Permission denied" }, 403);
    }

    const parseBoolParam = (name: string) => {
      const raw = c.req.query(name);
      return raw !== "false" && raw !== "0";
    };
    const includeEntries = parseBoolParam("includeEntries");
    const includeMoments = parseBoolParam("includeMoments");
    const includeComments = parseBoolParam("includeComments");
    const includeFriends = parseBoolParam("includeFriends");

    const db = c.get("db");
    const [feedRows, tagJoinRows, momentRows, commentRows, friendRows] = await Promise.all([
      includeEntries ? db.select().from(feeds).orderBy(asc(feeds.id)) : Promise.resolve([]),
      includeEntries
        ? db
            .select({ feedId: feedHashtags.feedId, name: hashtags.name })
            .from(feedHashtags)
            .innerJoin(hashtags, eq(feedHashtags.hashtagId, hashtags.id))
        : Promise.resolve([]),
      includeMoments ? db.select().from(moments).orderBy(asc(moments.id)) : Promise.resolve([]),
      includeComments
        ? db
            .select({
              id: comments.id,
              feedId: comments.feedId,
              authorUsername: users.username,
              content: comments.content,
              guestName: comments.guestName,
              guestEmail: comments.guestEmail,
              guestWebsite: comments.guestWebsite,
              approved: comments.approved,
              createdAt: comments.createdAt,
            })
            .from(comments)
            .leftJoin(users, eq(comments.userId, users.id))
            .orderBy(asc(comments.id))
        : Promise.resolve([]),
      includeFriends
        ? db.select().from(friends).orderBy(asc(friends.sort_order), asc(friends.id))
        : Promise.resolve([]),
    ]);

    const tagsByFeed = new Map<number, string[]>();
    for (const row of tagJoinRows) {
      const list = tagsByFeed.get(row.feedId) ?? [];
      list.push(row.name);
      tagsByFeed.set(row.feedId, list);
    }

    const imageUrls = new Set<string>();
    const exportFeeds = feedRows.map((f) => {
      for (const u of extractImageUrls(f.content)) imageUrls.add(u);
      return {
        id: f.id,
        type: "post" as const,
        alias: f.alias,
        title: f.title,
        summary: f.summary,
        aiSummary: f.ai_summary,
        content: f.content,
        listed: f.listed,
        draft: f.draft,
        pinned: f.top,
        tags: tagsByFeed.get(f.id) ?? [],
        createdAt: toIsoString(f.createdAt),
        updatedAt: toIsoString(f.updatedAt),
      };
    });

    const exportMoments = momentRows.map((m) => {
      for (const u of extractImageUrls(m.content)) imageUrls.add(u);
      return {
        id: m.id,
        content: m.content,
        createdAt: toIsoString(m.createdAt),
        updatedAt: toIsoString(m.updatedAt),
      };
    });

    const exportComments = commentRows.map((cm) => ({
      id: cm.id,
      feedId: cm.feedId,
      parentId: null,
      authorUsername: cm.authorUsername ?? null,
      content: cm.content,
      guestName: cm.guestName,
      guestEmail: cm.guestEmail,
      guestWebsite: cm.guestWebsite,
      approved: cm.approved,
      createdAt: toIsoString(cm.createdAt),
    }));

    const exportFriends = friendRows.map((fr) => {
      if (fr.avatar) imageUrls.add(fr.avatar);
      return {
        id: fr.id,
        name: fr.name,
        desc: fr.desc,
        avatar: fr.avatar,
        url: fr.url,
        accepted: fr.accepted,
        health: fr.health,
        sortOrder: fr.sort_order,
        createdAt: toIsoString(fr.createdAt),
      };
    });

    const images: Array<{ path: string; originalUrl: string; mimeType: string }> = [];
    const zipEntries: Record<string, Uint8Array> = {};
    const folder = c.env.S3_FOLDER ? `${c.env.S3_FOLDER.replace(/\/+$/, "")}/` : "";
    let imgIdx = 0;

    for (const url of imageUrls) {
      let bytes: Uint8Array | null = null;
      let mimeType = "image/png";

      const blobKey = extractBlobKey(url);
      if (blobKey && c.env.R2_BUCKET) {
        const keyCandidates = folder && !blobKey.startsWith(folder)
          ? [`${folder}${blobKey}`, blobKey]
          : [blobKey];
        for (const candidate of keyCandidates) {
          const obj = await c.env.R2_BUCKET.get(candidate);
          if (obj) {
            bytes = new Uint8Array(await obj.arrayBuffer());
            mimeType = obj.httpMetadata?.contentType || "image/png";
            break;
          }
        }
      }

      if (!bytes && /^https?:\/\//i.test(url)) {
        try {
          const res = await fetch(url, { signal: AbortSignal.timeout(4000) });
          if (res.ok) {
            const len = Number(res.headers.get("content-length") ?? "0");
            if (len <= MAX_IMAGE_BYTES) {
              bytes = new Uint8Array(await res.arrayBuffer());
              mimeType = res.headers.get("content-type")?.split(";")[0]?.trim() || "image/png";
            }
          }
        } catch {
          // Skip unreachable external images cleanly
        }
      }

      if (!bytes || bytes.byteLength === 0 || bytes.byteLength > MAX_IMAGE_BYTES) continue;
      imgIdx += 1;
      const ext = mimeType.split("/")[1]?.replace(/[^a-z0-9]/gi, "") || "png";
      const path = `images/${String(imgIdx).padStart(4, "0")}.${ext}`;
      images.push({ path, originalUrl: url, mimeType });
      zipEntries[path] = bytes;
    }

    const manifest = {
      version: "rin-export-v1",
      source: "main",
      exportedAt: new Date().toISOString(),
    };

    zipEntries["manifest.json"] = strToU8(JSON.stringify(manifest, null, 2));
    zipEntries["feeds.json"] = strToU8(JSON.stringify(exportFeeds, null, 2));
    zipEntries["moments.json"] = strToU8(JSON.stringify(exportMoments, null, 2));
    zipEntries["comments.json"] = strToU8(JSON.stringify(exportComments, null, 2));
    zipEntries["friends.json"] = strToU8(JSON.stringify(exportFriends, null, 2));
    zipEntries["images.json"] = strToU8(JSON.stringify(images, null, 2));

    const zipBytes = zipSync(zipEntries, { level: 6 });
    const dateTag = new Date().toISOString().slice(0, 10);

    const bodyBuffer = zipBytes.buffer.slice(
      zipBytes.byteOffset,
      zipBytes.byteOffset + zipBytes.byteLength,
    ) as ArrayBuffer;
    return new Response(bodyBuffer, {
      status: 200,
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="rin-backup-${dateTag}.zip"`,
      },
    });
  });

  return app;
}
