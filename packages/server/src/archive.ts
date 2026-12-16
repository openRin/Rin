import {
  strFromU8,
  strToU8,
  unzipSync,
  Zip,
  ZipDeflate,
  ZipPassThrough,
  type Zippable,
  zipSync,
} from "fflate";
import {
  allocateUniqueFolderName,
  parseFrontmatter,
  resolveArchiveRelativePath,
  serializeFrontmatter,
} from "./archive-yaml.ts";
import { AppError } from "./errors.ts";

export interface RinArchiveManifest {
  version: "rin-export-v1" | "rin-export-v2";
  source: "main" | "next";
  exportedAt: string;
}

export interface RinArchiveTranslation {
  locale: string;
  title: string;
  summary?: string;
  aiSummary?: string | null;
  contentMd: string;
  sortOrder?: number;
}

export interface RinArchiveFeed {
  id: number;
  type?: "post" | "page";
  alias?: string | null;
  slug?: string | null;
  title?: string | null;
  summary?: string | null;
  aiSummary?: string | null;
  content?: string;
  listed?: number | boolean;
  draft?: number | boolean;
  status?: "draft" | "published" | "archived";
  pinned?: number | boolean;
  coverImage?: string | null;
  tags?: string[];
  translations?: RinArchiveTranslation[];
  createdAt?: string | null;
  updatedAt?: string | null;
  publishedAt?: string | null;
  baseDir?: string;
}

export interface RinArchiveMoment {
  id?: number;
  content: string;
  translations?: Record<string, { contentMd: string }>;
  mediaUrls?: string[];
  createdAt?: string | null;
  updatedAt?: string | null;
  baseDir?: string;
}

export interface RinArchiveComment {
  id?: number;
  feedId: number;
  entrySlug?: string | null;
  parentId?: number | null;
  authorUsername?: string | null;
  content: string;
  guestName?: string | null;
  guestEmail?: string | null;
  guestWebsite?: string | null;
  approved?: number | boolean;
  status?: "pending" | "approved" | "rejected" | "spam";
  createdAt?: string | null;
}

export interface RinArchiveFriend {
  id?: number;
  name: string;
  desc?: string | null;
  avatar: string;
  url: string;
  rssUrl?: string | null;
  accepted?: number | boolean;
  status?: "pending" | "approved" | "rejected";
  health?: string | null;
  sortOrder?: number;
  createdAt?: string | null;
  baseDir?: string;
}

export interface RinArchiveImageEntry {
  path: string;
  originalUrl: string;
  mimeType: string;
}

export interface RinArchiveData {
  manifest: RinArchiveManifest;
  feeds: RinArchiveFeed[];
  moments: RinArchiveMoment[];
  comments: RinArchiveComment[];
  friends: RinArchiveFriend[];
  images: RinArchiveImageEntry[];
  imageFiles: Map<string, Uint8Array>;
}

const IMAGE_URL_RE = /!\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)|<img\b[^>]*\bsrc=["']([^"']+)["']/gi;
const DATA_IMAGE_RE = /data:image\/([a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)/gi;
const MAX_INLINE_IMAGE_BYTES = 10 * 1024 * 1024;

const DATA_IMAGE_MIME_MAP: Record<string, { mimeType: string; ext: string }> = {
  png: { mimeType: "image/png", ext: "png" },
  jpeg: { mimeType: "image/jpeg", ext: "jpg" },
  jpg: { mimeType: "image/jpeg", ext: "jpg" },
  webp: { mimeType: "image/webp", ext: "webp" },
  gif: { mimeType: "image/gif", ext: "gif" },
  avif: { mimeType: "image/avif", ext: "avif" },
  "svg+xml": { mimeType: "image/svg+xml", ext: "svg" },
};

const EXT_TO_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
  svg: "image/svg+xml",
};

function decodeBase64Bytes(rawBase64: string): Uint8Array | null {
  try {
    const clean = rawBase64.replace(/\s+/g, "");
    if (!clean || clean.length * 0.75 > MAX_INLINE_IMAGE_BYTES + 4) {
      return null;
    }
    const binary = atob(clean);
    if (binary.length === 0 || binary.length > MAX_INLINE_IMAGE_BYTES) {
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

export function extractInlineDataImagesToRelative(
  text: string,
  allocateFile: (mimeType: string, ext: string, bytes: Uint8Array, dedupeKey: string) => string,
): string {
  if (!text?.includes("data:image/")) {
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

export function extractImageUrlsFromText(text: string): string[] {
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

export function rewriteImageUrls(text: string, urlMap: ReadonlyMap<string, string>): string {
  if (!text || urlMap.size === 0) return text;
  let next = text;
  for (const [oldUrl, newUrl] of urlMap) {
    if (oldUrl !== newUrl && next.includes(oldUrl)) {
      next = next.split(oldUrl).join(newUrl);
    }
  }
  return next;
}

function isSvgPathOrMime(path: string, mimeType?: string): boolean {
  return path.toLowerCase().endsWith(".svg") || Boolean(mimeType?.toLowerCase().includes("svg"));
}

export function buildFeedMarkdownFile(
  feed: {
    id: number;
    type: "post" | "page";
    slug: string;
    locale?: string;
    title: string;
    summary?: string | null;
    aiSummary?: string | null;
    status?: string;
    listed?: boolean;
    pinned?: boolean;
    cover?: string | null;
    tags?: string[];
    sortOrder?: number;
    createdAt?: string | null;
    updatedAt?: string | null;
    publishedAt?: string | null;
  },
  body: string,
): string {
  return serializeFrontmatter(
    {
      id: feed.id,
      type: feed.type,
      slug: feed.slug,
      ...(feed.locale ? { locale: feed.locale } : {}),
      title: feed.title,
      ...(feed.summary ? { summary: feed.summary } : {}),
      ...(feed.aiSummary ? { aiSummary: feed.aiSummary } : {}),
      ...(feed.status ? { status: feed.status } : {}),
      ...(feed.listed !== undefined ? { listed: feed.listed } : {}),
      ...(feed.pinned !== undefined ? { pinned: feed.pinned } : {}),
      ...(feed.cover ? { cover: feed.cover } : {}),
      ...(feed.tags && feed.tags.length > 0 ? { tags: feed.tags } : {}),
      ...(feed.sortOrder !== undefined ? { sortOrder: feed.sortOrder } : {}),
      ...(feed.createdAt ? { createdAt: feed.createdAt } : {}),
      ...(feed.updatedAt ? { updatedAt: feed.updatedAt } : {}),
      ...(feed.publishedAt ? { publishedAt: feed.publishedAt } : {}),
    },
    body,
  );
}

export function buildMomentMarkdownFile(
  moment: {
    id?: number;
    locale?: string;
    media?: string[];
    createdAt?: string | null;
    updatedAt?: string | null;
  },
  body: string,
): string {
  return serializeFrontmatter(
    {
      ...(moment.id !== undefined ? { id: moment.id } : {}),
      ...(moment.locale ? { locale: moment.locale } : {}),
      ...(moment.media && moment.media.length > 0 ? { media: moment.media } : {}),
      ...(moment.createdAt ? { createdAt: moment.createdAt } : {}),
      ...(moment.updatedAt ? { updatedAt: moment.updatedAt } : {}),
    },
    body,
  );
}

export function buildRinArchiveZip(data: RinArchiveData): Uint8Array {
  const mimeByPath = new Map(data.images.map((img) => [img.path, img.mimeType]));
  if (data.manifest.version === "rin-export-v1") {
    const files: Zippable = {
      "manifest.json": [strToU8(JSON.stringify(data.manifest)), { level: 1 }],
      "feeds.json": [strToU8(JSON.stringify(data.feeds)), { level: 1 }],
      "moments.json": [strToU8(JSON.stringify(data.moments)), { level: 1 }],
      "comments.json": [strToU8(JSON.stringify(data.comments)), { level: 1 }],
      "friends.json": [strToU8(JSON.stringify(data.friends)), { level: 1 }],
      "images.json": [strToU8(JSON.stringify(data.images)), { level: 1 }],
    };
    for (const [path, bytes] of data.imageFiles) {
      const level = isSvgPathOrMime(path, mimeByPath.get(path)) ? 1 : 0;
      files[path] = [bytes, { level }];
    }
    return zipSync(files);
  }

  const files: Zippable = {
    "manifest.json": [strToU8(JSON.stringify(data.manifest)), { level: 1 }],
    "comments.json": [strToU8(JSON.stringify(data.comments)), { level: 1 }],
    "friends.json": [strToU8(JSON.stringify(data.friends)), { level: 1 }],
  };

  const usedPostDirs = new Set<string>();
  const usedPageDirs = new Set<string>();
  for (const feed of data.feeds) {
    const type = feed.type === "page" ? "page" : "post";
    const rootDir = type === "page" ? "pages" : "posts";
    const used = type === "page" ? usedPageDirs : usedPostDirs;
    const rawSlug = feed.slug || feed.alias || String(feed.id || "entry");
    const folder =
      feed.baseDir?.split("/")[1] || allocateUniqueFolderName(rawSlug, String(feed.id), used);
    const dir = `${rootDir}/${folder}`;
    const trs =
      feed.translations && feed.translations.length > 0
        ? feed.translations
        : [
            {
              locale: "zh-CN",
              title: feed.title ?? rawSlug,
              summary: feed.summary ?? "",
              aiSummary: feed.aiSummary ?? null,
              contentMd: feed.content ?? "",
            },
          ];
    trs.forEach((tr, idx) => {
      const filename = idx === 0 ? `${dir}/index.md` : `${dir}/index.${tr.locale}.md`;
      const md = buildFeedMarkdownFile(
        {
          id: feed.id,
          type,
          slug: feed.slug ?? feed.alias ?? rawSlug,
          locale: tr.locale,
          title: tr.title,
          summary: tr.summary,
          aiSummary: tr.aiSummary,
          status: feed.status ?? (feed.draft ? "draft" : "published"),
          listed: feed.listed !== undefined ? Boolean(feed.listed) : true,
          pinned: feed.pinned !== undefined ? Boolean(feed.pinned) : false,
          cover: feed.coverImage,
          tags: feed.tags,
          sortOrder: idx,
          createdAt: feed.createdAt,
          updatedAt: feed.updatedAt,
          publishedAt: feed.publishedAt,
        },
        tr.contentMd,
      );
      files[filename] = [strToU8(md), { level: 1 }];
    });
  }

  data.moments.forEach((m, idx) => {
    const folder = m.baseDir?.split("/")[1] || String(m.id ?? idx + 1).padStart(4, "0");
    const dir = `moments/${folder}`;
    files[`${dir}/index.md`] = [
      strToU8(
        buildMomentMarkdownFile(
          {
            id: m.id,
            media: m.mediaUrls,
            createdAt: m.createdAt,
            updatedAt: m.updatedAt,
          },
          m.content,
        ),
      ),
      { level: 1 },
    ];
    if (m.translations) {
      for (const [loc, tr] of Object.entries(m.translations)) {
        files[`${dir}/index.${loc}.md`] = [
          strToU8(buildMomentMarkdownFile({ id: m.id, locale: loc }, tr.contentMd)),
          { level: 1 },
        ];
      }
    }
  });

  for (const [path, bytes] of data.imageFiles) {
    const level = isSvgPathOrMime(path, mimeByPath.get(path)) ? 1 : 0;
    files[path] = [bytes, { level }];
  }
  return zipSync(files);
}

export interface RinArchiveStreamWriter {
  writeDeflate(filename: string, bytes: Uint8Array): void;
  writeImage(filename: string, mimeType: string, bytes: Uint8Array): void;
  close(): void;
  abort(err: unknown): void;
}

export function createRinArchiveZipStream(
  producer: (writer: RinArchiveStreamWriter) => Promise<void>,
): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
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

      const writer: RinArchiveStreamWriter = {
        writeDeflate(filename, bytes) {
          const entry = new ZipDeflate(filename, { level: 1 });
          zip.add(entry);
          entry.push(bytes, true);
        },
        writeImage(filename, mimeType, bytes) {
          if (isSvgPathOrMime(filename, mimeType)) {
            writer.writeDeflate(filename, bytes);
            return;
          }
          const entry = new ZipPassThrough(filename);
          zip.add(entry);
          entry.push(bytes, true);
        },
        close() {
          zip.end();
        },
        abort(err) {
          controller.error(err);
        },
      };

      try {
        await producer(writer);
      } catch (err) {
        writer.abort(err);
      }
    },
  });
}

function parseJsonEntry<T>(entries: Record<string, Uint8Array>, name: string, fallback: T): T {
  const raw = entries[name];
  if (!raw) return fallback;
  try {
    return JSON.parse(strFromU8(raw)) as T;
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

function inferMimeFromPath(path: string): string {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  return EXT_TO_MIME[ext] ?? "application/octet-stream";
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
      list.push({ filename, raw: strFromU8(rawBytes) });
      postGroups.set(dir, list);
    } else if (root === "moments") {
      const list = momentGroups.get(dir) ?? [];
      list.push({ filename, raw: strFromU8(rawBytes) });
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

export function parseRinArchiveZip(bytes: Uint8Array): RinArchiveData {
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(bytes);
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
