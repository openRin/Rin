import { asc, eq } from "drizzle-orm";
import { strToU8, Zip, ZipDeflate, ZipPassThrough } from "fflate";
import { Hono } from "hono";
import type { AppContext } from "../core/hono-types";
import { comments, feedHashtags, feeds, friends, hashtags, moments, users } from "../db/schema";
import { getStorageObject } from "../utils/storage";

const IMAGE_URL_RE = /!\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)|<img\b[^>]*\bsrc=["']([^"']+)["']/gi;
const DATA_IMAGE_RE = /data:image\/([a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)/gi;
const SAFE_YAML_PLAIN_RE = /^[A-Za-z0-9_./+@-][A-Za-z0-9_./+@-]*$/;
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

function formatYamlScalar(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "boolean" || typeof value === "number") return String(value);
  const str = String(value);
  if (str.length === 0) return '""';
  if (
    SAFE_YAML_PLAIN_RE.test(str) &&
    str !== "true" &&
    str !== "false" &&
    str !== "null" &&
    str !== "~" &&
    !Number.isFinite(Number(str))
  ) {
    return str;
  }
  return JSON.stringify(str);
}

function serializeFrontmatter(fields: Record<string, unknown>, body: string): string {
  const lines: string[] = ["---"];
  for (const [key, val] of Object.entries(fields)) {
    if (val === undefined) continue;
    if (Array.isArray(val)) {
      if (val.length === 0) {
        lines.push(`${key}: []`);
      } else {
        lines.push(`${key}:`);
        for (const item of val) {
          lines.push(`  - ${formatYamlScalar(item)}`);
        }
      }
      continue;
    }
    lines.push(`${key}: ${formatYamlScalar(val)}`);
  }
  lines.push("---", "");
  const cleanBody = body.replace(/^\r?\n+/, "");
  return cleanBody ? `${lines.join("\n")}\n${cleanBody}\n` : `${lines.join("\n")}`;
}

function sanitizeFolderName(raw: string, fallback: string): string {
  const cleaned = raw
    .trim()
    .replace(/[/\\<>:"|?*\p{Cc}]/gu, "-")
    .replace(/\.{2,}/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned || fallback;
}

function allocateFolderName(raw: string, fallback: string, used: Set<string>): string {
  const base = sanitizeFolderName(raw, fallback);
  if (!used.has(base)) {
    used.add(base);
    return base;
  }
  let n = 2;
  while (used.has(`${base}-${n}`)) {
    n += 1;
  }
  const candidate = `${base}-${n}`;
  used.add(candidate);
  return candidate;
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

function extractInlineDataImagesToRelative(
  text: string,
  allocateFile: (mimeType: string, ext: string, bytes: Uint8Array, dedupeKey: string) => string,
): string {
  if (!text || !text.includes("data:image/")) {
    return text;
  }
  return text.replace(DATA_IMAGE_RE, (full, rawSubType: string, rawBase64: string) => {
    const subType = rawSubType.toLowerCase();
    const spec = DATA_IMAGE_MIME_MAP[subType];
    if (!spec) return full;
    const dedupeKey = `data:image/${subType};base64,${rawBase64.replace(/\s+/g, "")}`;
    const bytes = decodeBase64Bytes(rawBase64);
    if (!bytes) return full;
    return allocateFile(spec.mimeType, spec.ext, bytes, dedupeKey);
  });
}

function extractImageUrls(text: string): string[] {
  if (!text) return [];
  const urls: string[] = [];
  for (const match of text.matchAll(IMAGE_URL_RE)) {
    const raw = (match[1] ?? match[2] ?? "").trim();
    if (raw && !raw.startsWith("data:") && !raw.startsWith("./")) {
      urls.push(raw);
    }
  }
  return urls;
}

function rewriteExportUrls(text: string, localMap: ReadonlyMap<string, string>): string {
  if (!text || localMap.size === 0) return text;
  let next = text;
  for (const [oldUrl, relPath] of localMap) {
    if (oldUrl !== relPath && next.includes(oldUrl)) {
      next = next.split(oldUrl).join(relPath);
    }
  }
  return next;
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
    env.S3_ENDPOINT && env.S3_BUCKET && env.S3_ACCESS_KEY_ID && env.S3_SECRET_ACCESS_KEY,
  );
}

async function fetchImageAsset(
  url: string,
  env: Env,
  folder: string,
  failedUrls: Set<string>,
): Promise<{ bytes: Uint8Array; mimeType: string } | null> {
  if (failedUrls.has(url)) return null;
  const storageKey = extractStorageKey(url, env);
  if (storageKey) {
    const keyCandidates =
      folder && !storageKey.startsWith(folder)
        ? [`${folder}${storageKey}`, storageKey]
        : [storageKey];

    if (env.R2_BUCKET) {
      for (const candidate of keyCandidates) {
        const obj = await env.R2_BUCKET.get(candidate);
        if (obj) {
          const bytes = new Uint8Array(await obj.arrayBuffer());
          const mimeType = obj.httpMetadata?.contentType || "image/png";
          if (bytes.byteLength > 0 && bytes.byteLength <= MAX_IMAGE_BYTES) {
            return { bytes, mimeType };
          }
          failedUrls.add(url);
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
            failedUrls.add(url);
            return null;
          }
        } catch {
          // Fall through to external fetch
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

  failedUrls.add(url);
  return null;
}

async function fetchUrlsConcurrently(
  urls: readonly string[],
  env: Env,
  folder: string,
  failedUrls: Set<string>,
  onImage: (entry: { url: string; bytes: Uint8Array; mimeType: string }) => void,
): Promise<void> {
  if (urls.length === 0) return;
  let cursor = 0;
  const workerCount = Math.min(EXPORT_FETCH_CONCURRENCY, urls.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < urls.length) {
        const currentUrl = urls[cursor];
        cursor += 1;
        if (!currentUrl) continue;
        const fetched = await fetchImageAsset(currentUrl, env, folder, failedUrls);
        if (!fetched) continue;
        onImage({ url: currentUrl, ...fetched });
      }
    }),
  );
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

function inferImageExt(mimeType: string): string {
  const sub = mimeType.split("/")[1]?.split(";")[0]?.trim().toLowerCase() ?? "png";
  if (sub === "jpeg") return "jpg";
  if (sub === "svg+xml") return "svg";
  return sub.replace(/[^a-z0-9]/gi, "") || "png";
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

    const feedAliasById = new Map(feedRows.map((f) => [f.id, f.alias]));
    const exportComments = commentRows.map((cm) => ({
      id: cm.id,
      feedId: cm.feedId,
      entrySlug: feedAliasById.get(cm.feedId) ?? null,
      parentId: null,
      authorUsername: cm.authorUsername ?? null,
      content: cm.content,
      guestName: cm.guestName,
      guestEmail: cm.guestEmail,
      guestWebsite: cm.guestWebsite,
      approved: cm.approved,
      createdAt: toIsoString(cm.createdAt),
    }));

    const manifest = {
      version: "rin-export-v2",
      source: "main",
      exportedAt: new Date().toISOString(),
    };
    const folderPrefix = c.env.S3_FOLDER ? `${c.env.S3_FOLDER.replace(/\/+$/, "")}/` : "";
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
          pushZipDeflate(zip, "comments.json", strToU8(JSON.stringify(exportComments)));

          const failedUrls = new Set<string>();
          const usedPostDirs = new Set<string>();

          for (const f of feedRows) {
            const slug = f.alias || String(f.id);
            const dirName = allocateFolderName(slug, String(f.id), usedPostDirs);
            const dir = `posts/${dirName}`;

            let fileIdx = 0;
            const inlineDedupe = new Map<string, string>();
            const localUrlMap = new Map<string, string>();

            const cleanedBody = includeImages
              ? extractInlineDataImagesToRelative(
                  f.content,
                  (mimeType, ext, bytes, dedupeKey) => {
                    const hit = inlineDedupe.get(dedupeKey);
                    if (hit) return hit;
                    fileIdx += 1;
                    const filename = `${String(fileIdx).padStart(4, "0")}.${ext}`;
                    const rel = `./${filename}`;
                    inlineDedupe.set(dedupeKey, rel);
                    pushZipImage(zip, `${dir}/${filename}`, mimeType, bytes);
                    return rel;
                  },
                )
              : f.content;

            if (includeImages) {
              const urls = [...new Set(extractImageUrls(cleanedBody))];
              await fetchUrlsConcurrently(urls, env, folderPrefix, failedUrls, ({ url, bytes, mimeType }) => {
                fileIdx += 1;
                const ext = inferImageExt(mimeType);
                const filename = `${String(fileIdx).padStart(4, "0")}.${ext}`;
                localUrlMap.set(url, `./${filename}`);
                pushZipImage(zip, `${dir}/${filename}`, mimeType, bytes);
              });
            }

            const finalBody = rewriteExportUrls(cleanedBody, localUrlMap);
            const mdText = serializeFrontmatter(
              {
                id: f.id,
                type: "post",
                slug,
                title: f.title ?? slug,
                ...(f.summary ? { summary: f.summary } : {}),
                ...(f.ai_summary ? { aiSummary: f.ai_summary } : {}),
                status: f.draft ? "draft" : "published",
                listed: Boolean(f.listed),
                pinned: Boolean(f.top),
                tags: tagsByFeed.get(f.id) ?? [],
                createdAt: toIsoString(f.createdAt),
                updatedAt: toIsoString(f.updatedAt),
              },
              finalBody,
            );
            pushZipDeflate(zip, `${dir}/index.md`, strToU8(mdText));
          }

          for (let mIdx = 0; mIdx < momentRows.length; mIdx += 1) {
            const m = momentRows[mIdx]!;
            const dir = `moments/${String(m.id ?? mIdx + 1).padStart(4, "0")}`;
            let fileIdx = 0;
            const inlineDedupe = new Map<string, string>();
            const localUrlMap = new Map<string, string>();

            const cleanedBody = includeImages
              ? extractInlineDataImagesToRelative(
                  m.content,
                  (mimeType, ext, bytes, dedupeKey) => {
                    const hit = inlineDedupe.get(dedupeKey);
                    if (hit) return hit;
                    fileIdx += 1;
                    const filename = `${String(fileIdx).padStart(4, "0")}.${ext}`;
                    const rel = `./${filename}`;
                    inlineDedupe.set(dedupeKey, rel);
                    pushZipImage(zip, `${dir}/${filename}`, mimeType, bytes);
                    return rel;
                  },
                )
              : m.content;

            if (includeImages) {
              const urls = [...new Set(extractImageUrls(cleanedBody))];
              await fetchUrlsConcurrently(urls, env, folderPrefix, failedUrls, ({ url, bytes, mimeType }) => {
                fileIdx += 1;
                const ext = inferImageExt(mimeType);
                const filename = `${String(fileIdx).padStart(4, "0")}.${ext}`;
                localUrlMap.set(url, `./${filename}`);
                pushZipImage(zip, `${dir}/${filename}`, mimeType, bytes);
              });
            }

            const mdText = serializeFrontmatter(
              {
                id: m.id,
                createdAt: toIsoString(m.createdAt),
                updatedAt: toIsoString(m.updatedAt),
              },
              rewriteExportUrls(cleanedBody, localUrlMap),
            );
            pushZipDeflate(zip, `${dir}/index.md`, strToU8(mdText));
          }

          const friendAvatarMap = new Map<string, string>();
          if (includeImages) {
            const avatarUrls = [
              ...new Set(friendRows.map((fr) => fr.avatar?.trim()).filter((u): u is string => Boolean(u))),
            ];
            let friendIdx = 0;
            await fetchUrlsConcurrently(
              avatarUrls,
              env,
              folderPrefix,
              failedUrls,
              ({ url, bytes, mimeType }) => {
                friendIdx += 1;
                const ext = inferImageExt(mimeType);
                const path = `friends/${String(friendIdx).padStart(4, "0")}.${ext}`;
                friendAvatarMap.set(url, `./${path}`);
                pushZipImage(zip, path, mimeType, bytes);
              },
            );
          }

          const exportFriends = friendRows.map((fr) => ({
            id: fr.id,
            name: fr.name,
            desc: fr.desc,
            avatar: fr.avatar ? (friendAvatarMap.get(fr.avatar) ?? fr.avatar) : "",
            url: fr.url,
            accepted: fr.accepted,
            health: fr.health,
            sortOrder: fr.sort_order,
            createdAt: toIsoString(fr.createdAt),
          }));
          pushZipDeflate(zip, "friends.json", strToU8(JSON.stringify(exportFriends)));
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
