import { Buffer } from "node:buffer";
import { AppError } from "@openrin/server/errors";
import { extractImageUrlsFromText, inferMimeFromPath } from "./archive-media.ts";
import type {
  RinArchiveComment,
  RinArchiveData,
  RinArchiveFeed,
  RinArchiveFriend,
  RinArchiveImageEntry,
  RinArchiveManifest,
  RinArchiveMoment,
  RinArchiveTranslation,
} from "./archive-types.ts";
import { parseFrontmatter, resolveArchiveRelativePath } from "./archive-yaml.ts";
import { MAX_TOTAL_BYTES, unzipNative } from "./zip-native.ts";

function parseJsonEntry<T>(entries: Record<string, Uint8Array>, name: string, fallback: T): T {
  const raw = entries[name];
  if (!raw) return fallback;
  try {
    return JSON.parse(Buffer.from(raw).toString("utf8")) as T;
  } catch {
    throw new AppError("VALIDATION_ERROR", 400, "importer.invalidArchive");
  }
}

function parseJsonArrayEntry<T>(
  entries: Record<string, Uint8Array>,
  name: string,
  fallback: T[],
): T[] {
  const parsed = parseJsonEntry<unknown>(entries, name, fallback);
  if (!Array.isArray(parsed)) {
    throw new AppError("VALIDATION_ERROR", 400, "importer.invalidArchive");
  }
  return parsed as T[];
}

function isMarkdownArchiveV2(entries: Record<string, Uint8Array>): boolean {
  return Object.keys(entries).some(
    (k) =>
      k.startsWith("posts/") ||
      k.startsWith("pages/") ||
      k.startsWith("moments/") ||
      k === "comments.json" ||
      k === "friends.json",
  );
}

function extractLocaleFromFilename(filename: string): string | null {
  const match = filename.match(/^index\.([A-Za-z0-9-]+)\.md$/i);
  return match?.[1] ?? null;
}

function parseV2MarkdownArchive(
  entries: Record<string, Uint8Array>,
  manifest: RinArchiveManifest,
): RinArchiveData {
  const postGroups = new Map<string, Array<{ filename: string; raw: string }>>();
  const momentGroups = new Map<string, Array<{ filename: string; raw: string }>>();

  for (const [path, rawBytes] of Object.entries(entries)) {
    if (!path.toLowerCase().endsWith(".md")) continue;
    const parts = path.split("/").filter(Boolean);
    if (parts.length < 3) continue;
    const root = parts[0];
    const dir = `${root}/${parts[1]}`;
    const filename = parts.slice(2).join("/");
    if (root === "posts" || root === "pages") {
      const list = postGroups.get(dir) ?? [];
      list.push({ filename, raw: Buffer.from(rawBytes).toString("utf8") });
      postGroups.set(dir, list);
    } else if (root === "moments") {
      const list = momentGroups.get(dir) ?? [];
      list.push({ filename, raw: Buffer.from(rawBytes).toString("utf8") });
      momentGroups.set(dir, list);
    }
  }

  const feeds: RinArchiveFeed[] = [];
  let syntheticFeedId = 0;
  for (const [baseDir, files] of [...postGroups.entries()].sort((a, b) =>
    a[0].localeCompare(b[0]),
  )) {
    const parsedFiles = files
      .map((f) => ({
        filename: f.filename,
        ...parseFrontmatter(f.raw),
      }))
      .sort((a, b) => {
        if (a.filename === "index.md") return -1;
        if (b.filename === "index.md") return 1;
        const sa = typeof a.data.sortOrder === "number" ? a.data.sortOrder : 999;
        const sb = typeof b.data.sortOrder === "number" ? b.data.sortOrder : 999;
        return sa !== sb ? sa - sb : a.filename.localeCompare(b.filename);
      });

    const primary = parsedFiles[0];
    if (!primary) continue;
    const d = primary.data;
    syntheticFeedId += 1;
    const isPage = baseDir.startsWith("pages/") || d.type === "page";
    const folderSlug = baseDir.split("/")[1] ?? String(syntheticFeedId);
    const id = typeof d.id === "number" && Number.isFinite(d.id) ? d.id : syntheticFeedId;
    const slug = typeof d.slug === "string" && d.slug ? d.slug : folderSlug;

    const translations: RinArchiveTranslation[] = parsedFiles.map((pf) => {
      const fileLocale = extractLocaleFromFilename(pf.filename);
      const locale =
        typeof pf.data.locale === "string" && pf.data.locale
          ? pf.data.locale
          : (fileLocale ?? "zh-CN");
      return {
        locale,
        title: typeof pf.data.title === "string" ? pf.data.title : slug,
        summary: typeof pf.data.summary === "string" ? pf.data.summary : "",
        aiSummary: typeof pf.data.aiSummary === "string" ? pf.data.aiSummary : null,
        contentMd: pf.body,
        sortOrder: typeof pf.data.sortOrder === "number" ? pf.data.sortOrder : undefined,
      };
    });

    const rawTags = Array.isArray(d.tags)
      ? d.tags.map((t) => String(t).trim()).filter(Boolean)
      : [];
    const status =
      d.status === "draft" || d.status === "published" || d.status === "archived"
        ? d.status
        : d.draft === true
          ? "draft"
          : "published";

    feeds.push({
      id,
      type: isPage ? "page" : "post",
      alias: slug,
      slug,
      title: translations[0]?.title ?? slug,
      summary: translations[0]?.summary ?? "",
      aiSummary: translations[0]?.aiSummary ?? null,
      content: translations[0]?.contentMd ?? "",
      listed: typeof d.listed === "boolean" ? d.listed : true,
      draft: status === "draft",
      status,
      pinned: typeof d.pinned === "boolean" ? d.pinned : false,
      coverImage: typeof d.cover === "string" ? d.cover : null,
      tags: rawTags,
      translations,
      createdAt: typeof d.createdAt === "string" ? d.createdAt : null,
      updatedAt: typeof d.updatedAt === "string" ? d.updatedAt : null,
      publishedAt: typeof d.publishedAt === "string" ? d.publishedAt : null,
      baseDir,
    });
  }

  const moments: RinArchiveMoment[] = [];
  for (const [baseDir, files] of [...momentGroups.entries()].sort((a, b) =>
    a[0].localeCompare(b[0]),
  )) {
    const parsedFiles = files
      .map((f) => ({ filename: f.filename, ...parseFrontmatter(f.raw) }))
      .sort((a, b) => {
        if (a.filename === "index.md") return -1;
        if (b.filename === "index.md") return 1;
        return a.filename.localeCompare(b.filename);
      });
    const primary = parsedFiles[0];
    if (!primary) continue;
    const d = primary.data;
    const translations: Record<string, { contentMd: string }> = {};
    for (const pf of parsedFiles.slice(1)) {
      const loc =
        (typeof pf.data.locale === "string" && pf.data.locale) ||
        extractLocaleFromFilename(pf.filename);
      if (loc && pf.body.trim()) {
        translations[loc] = { contentMd: pf.body };
      }
    }
    moments.push({
      id: typeof d.id === "number" ? d.id : undefined,
      content: primary.body,
      ...(Object.keys(translations).length > 0 ? { translations } : {}),
      mediaUrls: Array.isArray(d.media) ? d.media.map((u) => String(u).trim()).filter(Boolean) : [],
      createdAt: typeof d.createdAt === "string" ? d.createdAt : null,
      updatedAt: typeof d.updatedAt === "string" ? d.updatedAt : null,
      baseDir,
    });
  }

  const comments = parseJsonArrayEntry<RinArchiveComment>(entries, "comments.json", []);
  const friends = parseJsonArrayEntry<RinArchiveFriend>(entries, "friends.json", []).map((fr) => ({
    ...fr,
    baseDir: "",
  }));

  const images: RinArchiveImageEntry[] = [];
  const imageFiles = new Map<string, Uint8Array>();
  const seenPaths = new Set<string>();

  const registerRelativeRef = (baseDir: string, ref: string | null | undefined) => {
    if (!ref) return;
    const zipPath = resolveArchiveRelativePath(baseDir, ref);
    if (!zipPath || seenPaths.has(zipPath)) return;
    const fileBytes = entries[zipPath];
    if (!fileBytes) return;
    seenPaths.add(zipPath);
    imageFiles.set(zipPath, fileBytes);
    images.push({ path: zipPath, originalUrl: ref, mimeType: inferMimeFromPath(zipPath) });
  };

  for (const feed of feeds) {
    const dir = feed.baseDir ?? "";
    registerRelativeRef(dir, feed.coverImage);
    for (const u of extractImageUrlsFromText(feed.content ?? "")) registerRelativeRef(dir, u);
    for (const tr of feed.translations ?? []) {
      for (const u of extractImageUrlsFromText(tr.contentMd)) registerRelativeRef(dir, u);
    }
  }
  for (const m of moments) {
    const dir = m.baseDir ?? "";
    for (const u of extractImageUrlsFromText(m.content)) registerRelativeRef(dir, u);
    for (const u of m.mediaUrls ?? []) registerRelativeRef(dir, u);
    if (m.translations) {
      for (const tr of Object.values(m.translations)) {
        for (const u of extractImageUrlsFromText(tr.contentMd)) registerRelativeRef(dir, u);
      }
    }
  }
  for (const fr of friends) {
    registerRelativeRef("", fr.avatar);
  }

  return { manifest, feeds, moments, comments, friends, images, imageFiles };
}

export async function parseRinArchiveZip(bytes: Uint8Array): Promise<RinArchiveData> {
  let entries: Record<string, Uint8Array>;
  try {
    const maxDeflatedBytes = Math.max(0, MAX_TOTAL_BYTES - bytes.byteLength);
    entries = await unzipNative(bytes, { maxTotalBytes: maxDeflatedBytes });
  } catch {
    throw new AppError("VALIDATION_ERROR", 400, "importer.invalidArchive");
  }
  const manifest = parseJsonEntry<RinArchiveManifest | null>(entries, "manifest.json", null);
  if (manifest?.version === "rin-export-v1") {
    const feeds = parseJsonArrayEntry<RinArchiveFeed>(entries, "feeds.json", []);
    const moments = parseJsonArrayEntry<RinArchiveMoment>(entries, "moments.json", []);
    const comments = parseJsonArrayEntry<RinArchiveComment>(entries, "comments.json", []);
    const friends = parseJsonArrayEntry<RinArchiveFriend>(entries, "friends.json", []);
    const images = parseJsonArrayEntry<RinArchiveImageEntry>(entries, "images.json", []);
    const imageFiles = new Map<string, Uint8Array>();
    for (const img of images) {
      if (!img || typeof img.path !== "string") continue;
      const fileBytes = entries[img.path];
      if (fileBytes) {
        imageFiles.set(img.path, fileBytes);
      }
    }
    return { manifest, feeds, moments, comments, friends, images, imageFiles };
  }

  if (manifest?.version === "rin-export-v2") {
    return parseV2MarkdownArchive(entries, manifest);
  }

  if (!manifest && isMarkdownArchiveV2(entries)) {
    return parseV2MarkdownArchive(entries, {
      version: "rin-export-v2",
      source: "next",
      exportedAt: new Date().toISOString(),
    });
  }

  throw new AppError("VALIDATION_ERROR", 400, "importer.invalidManifest");
}
