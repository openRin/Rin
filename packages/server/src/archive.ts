import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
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

export function buildRinArchiveZip(data: RinArchiveData): Uint8Array {
  const files: Record<string, Uint8Array> = {
    "manifest.json": strToU8(JSON.stringify(data.manifest, null, 2)),
    "feeds.json": strToU8(JSON.stringify(data.feeds, null, 2)),
    "moments.json": strToU8(JSON.stringify(data.moments, null, 2)),
    "comments.json": strToU8(JSON.stringify(data.comments, null, 2)),
    "friends.json": strToU8(JSON.stringify(data.friends, null, 2)),
    "images.json": strToU8(JSON.stringify(data.images, null, 2)),
  };
  for (const [path, bytes] of data.imageFiles) {
    files[path] = bytes;
  }
  return zipSync(files, { level: 6 });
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
