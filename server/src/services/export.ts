import { asc, eq } from "drizzle-orm";
import { strToU8, Zip, ZipDeflate, ZipPassThrough } from "fflate";
import { Hono } from "hono";
import type { AppContext } from "../core/hono-types";
import { comments, feedHashtags, feeds, friends, hashtags, moments, users } from "../db/schema";
import { getStorageObject } from "../utils/storage";

const IMAGE_URL_RE = /!\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)|<img\b[^>]*\bsrc=["']([^"']+)["']/gi;
const DATA_IMAGE_RE = /data:image\/([a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)/gi;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const EXPORT_FETCH_CONCURRENCY = 8;
const EXTERNAL_FETCH_TIMEOUT_MS = 3000;

const DATA_IMAGE_MIME_MAP: Record<string, { mimeType: string; ext: string }> = {
  png: { mimeType: "image/png", ext: "png" },
  jpeg: { mimeType: "image/jpeg", ext: "jpg" },
  jpg: { mimeType: "image/jpeg", ext: "jpg" },
  webp: { mimeType: "image/webp", ext: "webp" },
  gif: { mimeType: "image/gif", ext: "gif" },
  avif: { mimeType: "image/avif", ext: "avif" },
  "svg+xml": { mimeType: "image/svg+xml", ext: "svg" },
};

interface ExportImageMeta {
  path: string;
  originalUrl: string;
  mimeType: string;
}

interface InlineImageBinary {
  path: string;
  mimeType: string;
  bytes: Uint8Array;
}

interface InlineExtractState {
  nextIndex: () => number;
  dedupe: Map<string, string>;
  images: ExportImageMeta[];
  binaries: InlineImageBinary[];
}

function decodeBase64Bytes(rawBase64: string): Uint8Array | null {
  try {
    const clean = rawBase64.replace(/\s+/g, "");
    if (!clean || clean.length * 0.75 > MAX_IMAGE_BYTES + 4) {
      return null;
    }
    const binary = atob(clean);
    if (binary.length === 0 || binary.length > MAX_IMAGE_BYTES) {
      return null;
    }
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

function extractInlineDataImages(text: string, state: InlineExtractState): string {
  if (!text || !text.includes("data:image/")) {
    return text;
  }
  return text.replace(DATA_IMAGE_RE, (full, rawSubType: string, rawBase64: string) => {
    const subType = rawSubType.toLowerCase();
    const spec = DATA_IMAGE_MIME_MAP[subType];
    if (!spec) {
      return full;
    }
    const normalizedKey = `data:image/${subType};base64,${rawBase64.replace(/\s+/g, "")}`;
    const existing = state.dedupe.get(normalizedKey);
    if (existing) {
      return existing;
    }
    const bytes = decodeBase64Bytes(rawBase64);
    if (!bytes) {
      return full;
    }
    const idx = state.nextIndex();
    const path = `images/${String(idx).padStart(4, "0")}.${spec.ext}`;
    const replacementUrl = `rin-inline://${path}`;
    state.dedupe.set(normalizedKey, replacementUrl);
    state.images.push({ path, originalUrl: replacementUrl, mimeType: spec.mimeType });
    state.binaries.push({ path, mimeType: spec.mimeType, bytes });
    return replacementUrl;
  });
}

function extractImageUrls(text: string): string[] {
  if (!text) return [];
  const urls: string[] = [];
  for (const match of text.matchAll(IMAGE_URL_RE)) {
    const raw = (match[1] ?? match[2] ?? "").trim();
    if (raw && !raw.startsWith("data:") && !raw.startsWith("rin-inline://")) {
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

function decodeStorageSegments(rawPath: string): string {
  return rawPath
    .split("/")
    .filter((s) => s.length > 0)
    .map((s) => {
      try {
        return decodeURIComponent(s);
      } catch {
        return s;
      }
    })
    .join("/");
}

function extractStorageKey(url: string, env: Env): string | null {
  try {
    const accessHost = env.S3_ACCESS_HOST?.trim().replace(/\/+$/, "");
    if (accessHost && url.startsWith(`${accessHost}/`)) {
      const rest = url.slice(accessHost.length + 1).split(/[?#]/)[0] ?? "";
      return rest ? decodeStorageSegments(rest) : null;
    }
    const parsed = url.startsWith("/") ? new URL(url, "https://rin.local") : new URL(url);
    const match = parsed.pathname.match(/^\/(?:api\/)?blob\/(.+)$/);
    if (!match?.[1]) return null;
    return decodeStorageSegments(match[1]);
  } catch {
    return null;
  }
}

async function readResponseBytesLimited(
  res: Response,
  maxBytes: number,
): Promise<Uint8Array | null> {
  const contentLength = Number(res.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await res.body?.cancel().catch(() => {});
    return null;
  }
  if (!res.body) {
    return null;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  }
  if (total === 0) return null;
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

function hasS3Credentials(env: Env): boolean {
  return Boolean(
    env.S3_ENDPOINT &&
      env.S3_BUCKET &&
      env.S3_ACCESS_KEY_ID &&
      env.S3_SECRET_ACCESS_KEY,
  );
}

async function fetchImageAsset(
  url: string,
  env: Env,
  folder: string,
): Promise<{ bytes: Uint8Array; mimeType: string } | null> {
  const storageKey = extractStorageKey(url, env);
  if (storageKey) {
    const keyCandidates =
      folder && !storageKey.startsWith(folder) ? [`${folder}${storageKey}`, storageKey] : [storageKey];

    if (env.R2_BUCKET) {
      for (const candidate of keyCandidates) {
        const obj = await env.R2_BUCKET.get(candidate);
        if (obj) {
          const bytes = new Uint8Array(await obj.arrayBuffer());
          const mimeType = obj.httpMetadata?.contentType || "image/png";
          if (bytes.byteLength > 0 && bytes.byteLength <= MAX_IMAGE_BYTES) {
            return { bytes, mimeType };
          }
          return null;
        }
      }
    } else if (hasS3Credentials(env)) {
      for (const candidate of keyCandidates) {
        try {
          const res = await getStorageObject(env, candidate);
          if (res) {
            const bytes = await readResponseBytesLimited(res, MAX_IMAGE_BYTES);
            const mimeType = res.headers.get("content-type")?.split(";")[0]?.trim() || "image/png";
            if (bytes && bytes.byteLength > 0) {
              return { bytes, mimeType };
            }
            return null;
          }
        } catch {
          // Fall through to external fetch if direct S3 read fails
        }
      }
    }
  }

  if (/^https?:\/\//i.test(url)) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(EXTERNAL_FETCH_TIMEOUT_MS) });
      if (res.ok) {
        const bytes = await readResponseBytesLimited(res, MAX_IMAGE_BYTES);
        if (bytes && bytes.byteLength > 0) {
          const mimeType = res.headers.get("content-type")?.split(";")[0]?.trim() || "image/png";
          return { bytes, mimeType };
        }
      } else {
        await res.body?.cancel().catch(() => {});
      }
    } catch {
      // Skip unreachable external images cleanly
    }
  }

  return null;
}

function pushZipDeflate(zip: Zip, filename: string, bytes: Uint8Array) {
  const entry = new ZipDeflate(filename, { level: 1 });
  zip.add(entry);
  entry.push(bytes, true);
}

function pushZipImage(zip: Zip, filename: string, mimeType: string, bytes: Uint8Array) {
  if (mimeType.toLowerCase().includes("svg")) {
    pushZipDeflate(zip, filename, bytes);
    return;
  }
  const entry = new ZipPassThrough(filename);
  zip.add(entry);
  entry.push(bytes, true);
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
    const includeImages = parseBoolParam("includeImages");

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

    let imgIdx = 0;
    const inlineState: InlineExtractState = {
      nextIndex: () => {
        imgIdx += 1;
        return imgIdx;
      },
      dedupe: new Map(),
      images: [],
      binaries: [],
    };

    const imageUrls = new Set<string>();
    const exportFeeds = feedRows.map((f) => {
      const content = includeImages ? extractInlineDataImages(f.content, inlineState) : f.content;
      if (includeImages) {
        for (const u of extractImageUrls(content)) imageUrls.add(u);
      }
      return {
        id: f.id,
        type: "post" as const,
        alias: f.alias,
        title: f.title,
        summary: f.summary,
        aiSummary: f.ai_summary,
        content,
        listed: f.listed,
        draft: f.draft,
        pinned: f.top,
        tags: tagsByFeed.get(f.id) ?? [],
        createdAt: toIsoString(f.createdAt),
        updatedAt: toIsoString(f.updatedAt),
      };
    });

    const exportMoments = momentRows.map((m) => {
      const content = includeImages ? extractInlineDataImages(m.content, inlineState) : m.content;
      if (includeImages) {
        for (const u of extractImageUrls(content)) imageUrls.add(u);
      }
      return {
        id: m.id,
        content,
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
      if (includeImages && fr.avatar) imageUrls.add(fr.avatar);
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

    const manifest = {
      version: "rin-export-v1",
      source: "main",
      exportedAt: new Date().toISOString(),
    };
    const folder = c.env.S3_FOLDER ? `${c.env.S3_FOLDER.replace(/\/+$/, "")}/` : "";
    const urlList = includeImages ? [...imageUrls] : [];
    const env = c.env;

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const zip = new Zip((err, chunk, final) => {
          if (err) {
            controller.error(err);
            return;
          }
          if (chunk && chunk.byteLength > 0) {
            controller.enqueue(chunk);
          }
          if (final) {
            controller.close();
          }
        });

        try {
          pushZipDeflate(zip, "manifest.json", strToU8(JSON.stringify(manifest)));
          pushZipDeflate(zip, "feeds.json", strToU8(JSON.stringify(exportFeeds)));
          pushZipDeflate(zip, "moments.json", strToU8(JSON.stringify(exportMoments)));
          pushZipDeflate(zip, "comments.json", strToU8(JSON.stringify(exportComments)));
          pushZipDeflate(zip, "friends.json", strToU8(JSON.stringify(exportFriends)));

          const images: ExportImageMeta[] = [...inlineState.images];
          for (const bin of inlineState.binaries) {
            pushZipImage(zip, bin.path, bin.mimeType, bin.bytes);
          }

          if (urlList.length > 0) {
            let cursor = 0;
            const workerCount = Math.min(EXPORT_FETCH_CONCURRENCY, urlList.length);
            await Promise.all(
              Array.from({ length: workerCount }, async () => {
                while (cursor < urlList.length) {
                  const currentUrl = urlList[cursor];
                  cursor += 1;
                  if (!currentUrl) continue;
                  const fetched = await fetchImageAsset(currentUrl, env, folder);
                  if (!fetched) continue;
                  imgIdx += 1;
                  const ext = fetched.mimeType.split("/")[1]?.replace(/[^a-z0-9]/gi, "") || "png";
                  const path = `images/${String(imgIdx).padStart(4, "0")}.${ext}`;
                  images.push({ path, originalUrl: currentUrl, mimeType: fetched.mimeType });
                  pushZipImage(zip, path, fetched.mimeType, fetched.bytes);
                }
              }),
            );
          }

          pushZipDeflate(zip, "images.json", strToU8(JSON.stringify(images)));
          zip.end();
        } catch (err) {
          controller.error(err);
        }
      },
    });

    const dateTag = new Date().toISOString().slice(0, 10);
    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="rin-backup-${dateTag}.zip"`,
      },
    });
  });

  return app;
}
