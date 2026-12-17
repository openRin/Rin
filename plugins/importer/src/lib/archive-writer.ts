import { Buffer } from "node:buffer";
import { isSvgPathOrMime } from "./archive-media.ts";
import type { RinArchiveData } from "./archive-types.ts";
import { allocateUniqueFolderName, serializeFrontmatter } from "./archive-yaml.ts";
import { buildNativeZip, createNativeZipStream } from "./zip-native.ts";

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

export async function buildRinArchiveZip(data: RinArchiveData): Promise<Uint8Array> {
  const mimeByPath = new Map(data.images.map((img) => [img.path, img.mimeType]));
  const items: Array<{ name: string; bytes: Uint8Array; compress: boolean }> = [];
  const pushJson = (name: string, value: unknown) => {
    items.push({ name, bytes: Buffer.from(JSON.stringify(value), "utf8"), compress: true });
  };

  if (data.manifest.version === "rin-export-v1") {
    pushJson("manifest.json", data.manifest);
    pushJson("feeds.json", data.feeds);
    pushJson("moments.json", data.moments);
    pushJson("comments.json", data.comments);
    pushJson("friends.json", data.friends);
    pushJson("images.json", data.images);
    for (const [path, bytes] of data.imageFiles) {
      items.push({
        name: path,
        bytes,
        compress: isSvgPathOrMime(path, mimeByPath.get(path)),
      });
    }
    return buildNativeZip(items);
  }

  pushJson("manifest.json", data.manifest);
  pushJson("comments.json", data.comments);
  pushJson("friends.json", data.friends);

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
      items.push({ name: filename, bytes: Buffer.from(md, "utf8"), compress: true });
    });
  }

  data.moments.forEach((m, idx) => {
    const folder = m.baseDir?.split("/")[1] || String(m.id ?? idx + 1).padStart(4, "0");
    const dir = `moments/${folder}`;
    items.push({
      name: `${dir}/index.md`,
      bytes: Buffer.from(
        buildMomentMarkdownFile(
          {
            id: m.id,
            media: m.mediaUrls,
            createdAt: m.createdAt,
            updatedAt: m.updatedAt,
          },
          m.content,
        ),
        "utf8",
      ),
      compress: true,
    });
    if (m.translations) {
      for (const [loc, tr] of Object.entries(m.translations)) {
        items.push({
          name: `${dir}/index.${loc}.md`,
          bytes: Buffer.from(
            buildMomentMarkdownFile({ id: m.id, locale: loc }, tr.contentMd),
            "utf8",
          ),
          compress: true,
        });
      }
    }
  });

  for (const [path, bytes] of data.imageFiles) {
    items.push({
      name: path,
      bytes,
      compress: isSvgPathOrMime(path, mimeByPath.get(path)),
    });
  }
  return buildNativeZip(items);
}

export interface RinArchiveStreamWriter {
  writeDeflate(filename: string, bytes: Uint8Array): Promise<void>;
  writeImage(filename: string, mimeType: string, bytes: Uint8Array): Promise<void>;
  close(): void;
  abort(err: unknown): void;
}

export function createRinArchiveZipStream(
  producer: (writer: RinArchiveStreamWriter) => Promise<void>,
): ReadableStream<Uint8Array> {
  return createNativeZipStream(async (nativeWriter) => {
    const writer: RinArchiveStreamWriter = {
      writeDeflate(filename, bytes) {
        return nativeWriter.writeDeflate(filename, bytes);
      },
      async writeImage(filename, mimeType, bytes) {
        if (isSvgPathOrMime(filename, mimeType)) {
          await nativeWriter.writeDeflate(filename, bytes);
          return;
        }
        nativeWriter.writeStore(filename, bytes);
      },
      close() {
        nativeWriter.close();
      },
      abort(err) {
        nativeWriter.abort(err);
      },
    };
    await producer(writer);
  });
}
