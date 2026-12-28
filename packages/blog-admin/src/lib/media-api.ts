import {
  apiRequest,
  cachedFetch,
  compressBlobToVariants,
  LIST_TTL_MS,
  patchCache,
  peekCache,
} from "@openrin/admin-runtime";
import type { MediaAssetDTO } from "@openrin/contracts";
import { type BlurHashMeta, encodeImageFileBlurHash } from "@openrin/ui/blurhash";

const MEDIA_LIST_KEY = "/api/v1/admin/media";
const MAX_PAGINATED_MEDIA_ITEMS = 10_000;
const MEDIA_PAGE_CONCURRENCY = 3;

interface MediaListPayload {
  items: MediaAssetDTO[];
  total?: number;
}

function appendUniqueMediaItems(
  target: MediaAssetDTO[],
  seenIds: Set<number>,
  incoming: readonly MediaAssetDTO[],
): void {
  for (const item of incoming) {
    if (seenIds.has(item.id)) continue;
    seenIds.add(item.id);
    target.push(item);
  }
}

async function fetchAllMediaPages(): Promise<MediaListPayload> {
  const first = await apiRequest<MediaListPayload>(MEDIA_LIST_KEY);
  const firstItems = first.items ?? [];
  const total = typeof first.total === "number" ? first.total : firstItems.length;
  if (firstItems.length === 0 || total <= firstItems.length) {
    return { items: firstItems, total };
  }

  const pageSize = Math.min(200, Math.max(1, firstItems.length));
  const targetTotal = Math.min(total, MAX_PAGINATED_MEDIA_ITEMS);
  const seenIds = new Set<number>();
  const items: MediaAssetDTO[] = [];
  appendUniqueMediaItems(items, seenIds, firstItems);

  let nextOffset = firstItems.length;
  while (nextOffset < targetTotal) {
    const offsets: number[] = [];
    for (
      let i = 0;
      i < MEDIA_PAGE_CONCURRENCY && nextOffset < targetTotal;
      i += 1, nextOffset += pageSize
    ) {
      offsets.push(nextOffset);
    }
    const pages = await Promise.all(
      offsets.map((offset) =>
        apiRequest<MediaListPayload>(`${MEDIA_LIST_KEY}?limit=${pageSize}&offset=${offset}`),
      ),
    );
    let reachedEnd = false;
    for (const page of pages) {
      const pageItems = page.items ?? [];
      appendUniqueMediaItems(items, seenIds, pageItems);
      if (pageItems.length < pageSize) {
        reachedEnd = true;
      }
    }
    if (reachedEnd) break;
  }

  return { items, total };
}

export const adminMediaApi = {
  peekMedia(): MediaListPayload | undefined {
    return peekCache<MediaListPayload>(MEDIA_LIST_KEY);
  },

  listMedia(force = false): Promise<MediaListPayload> {
    return cachedFetch<MediaListPayload>(
      MEDIA_LIST_KEY,
      async () => ({
        data: await fetchAllMediaPages(),
        etag: null,
      }),
      { ttlMs: LIST_TTL_MS, force },
    );
  },

  async uploadMedia(
    file: File,
  ): Promise<{ item: MediaAssetDTO; blurhashMeta: BlurHashMeta | null }> {
    const form = new FormData();
    form.append("file", file);
    let blurhashMeta: BlurHashMeta | null = null;
    try {
      const [compressed, computedHash] = await Promise.all([
        compressBlobToVariants(file).catch(() => null),
        encodeImageFileBlurHash(file).catch(() => null),
      ]);
      blurhashMeta = computedHash;
      if (compressed) {
        if (compressed.width > 0 && compressed.height > 0) {
          form.append("width", String(compressed.width));
          form.append("height", String(compressed.height));
        }
        for (const v of compressed.variants) {
          form.append(`variant_${v.preset}`, v.file);
          form.append(`variant_${v.preset}_w`, String(v.width));
          form.append(`variant_${v.preset}_h`, String(v.height));
        }
      }
      if (blurhashMeta?.hash) {
        form.append("blurhash", blurhashMeta.hash);
      }
    } catch {
      // Fall back cleanly to uploading original file if client-side compression fails
    }
    const res = await apiRequest<{ item: MediaAssetDTO }>("/api/v1/admin/media/upload", {
      method: "POST",
      body: form,
    });
    patchCache<MediaListPayload>(MEDIA_LIST_KEY, (prev) => ({
      items: [res.item, ...prev.items],
      ...(typeof prev.total === "number" ? { total: prev.total + 1 } : {}),
    }));
    return { ...res, blurhashMeta };
  },
};
