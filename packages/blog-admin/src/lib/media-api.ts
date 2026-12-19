import {
  apiRequest,
  cachedGet,
  compressBlobToVariants,
  patchCache,
  peekCache,
} from "@openrin/admin-runtime";
import type { MediaAssetDTO } from "@openrin/contracts";
import { type BlurHashMeta, encodeImageFileBlurHash } from "@openrin/ui/blurhash";

export const adminMediaApi = {
  peekMedia(): { items: MediaAssetDTO[] } | undefined {
    return peekCache<{ items: MediaAssetDTO[] }>("/api/v1/admin/media");
  },

  listMedia(force = false): Promise<{ items: MediaAssetDTO[] }> {
    return cachedGet("/api/v1/admin/media", force);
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
    patchCache<{ items: MediaAssetDTO[] }>("/api/v1/admin/media", (prev) => ({
      items: [res.item, ...prev.items],
    }));
    return { ...res, blurhashMeta };
  },
};
