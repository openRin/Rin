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
