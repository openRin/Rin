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
import { AppError } from "./errors.ts";

export interface RinArchiveManifest {
  version: "rin-export-v1";
  source: "main" | "next";
  exportedAt: string;
}

export interface RinArchiveTranslation {
  locale: string;
  title: string;
  summary?: string;
  aiSummary?: string | null;
  contentMd: string;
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
}

export interface RinArchiveMoment {
  id?: number;
  content: string;
  translations?: Record<string, { contentMd: string }>;
  mediaUrls?: string[];
  createdAt?: string | null;
  updatedAt?: string | null;
}

export interface RinArchiveComment {
  id?: number;
  feedId: number;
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

export interface InlineDataImageState {
  nextIndex: () => number;
  dedupe: Map<string, string>;
  images: RinArchiveImageEntry[];
  imageFiles: Map<string, Uint8Array>;
}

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

export function extractInlineDataImages(text: string, state: InlineDataImageState): string {
  if (!text?.includes("data:image/")) {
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
    state.imageFiles.set(path, bytes);
    return replacementUrl;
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

export function buildRinArchiveZip(data: RinArchiveData): Uint8Array {
  const mimeByPath = new Map(data.images.map((img) => [img.path, img.mimeType]));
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

export function parseRinArchiveZip(bytes: Uint8Array): RinArchiveData {
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(bytes);
  } catch {
    throw new AppError("VALIDATION_ERROR", 400, "importer.invalidArchive");
  }
  const manifest = parseJsonEntry<RinArchiveManifest | null>(entries, "manifest.json", null);
  if (manifest?.version !== "rin-export-v1") {
    throw new AppError("VALIDATION_ERROR", 400, "importer.invalidManifest");
  }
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
