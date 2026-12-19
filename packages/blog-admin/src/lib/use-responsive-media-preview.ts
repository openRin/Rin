import {
  buildMediaVariantsLookup,
  type MediaAssetDTO,
  type MediaVariantDTO,
  rewriteResponsiveImagesInHtml,
} from "@openrin/contracts";
import { ref } from "vue";
import { adminMediaApi } from "./media-api.ts";
import { handlePreviewImageError } from "./use-prose-preview.ts";

export { handlePreviewImageError };

/**
 * Shared responsive media variant lookup & HTML image rewriting for Admin previews
 * (`MarkdownEditor`, Moments list, etc.).
 */
export function useResponsiveMediaPreview(defaultSize: "sm" | "md" | "lg" = "md") {
  const variantsByUrl = ref<Map<string, readonly MediaVariantDTO[]>>(new Map());
  let mediaFetchPromise: Promise<void> | null = null;

  function syncVariantsFromAssets(items: readonly MediaAssetDTO[]) {
    variantsByUrl.value = buildMediaVariantsLookup(items);
  }

  function mergeUploadedAsset(item: MediaAssetDTO) {
    const cached = adminMediaApi.peekMedia();
    if (cached?.items) {
      syncVariantsFromAssets(cached.items);
      return;
    }
    if (item.variants?.length) {
      const next = new Map(variantsByUrl.value);
      for (const [k, v] of buildMediaVariantsLookup([item])) {
        next.set(k, v);
      }
      variantsByUrl.value = next;
    }
  }

  const initialMedia = adminMediaApi.peekMedia();
  if (initialMedia?.items?.length) {
    syncVariantsFromAssets(initialMedia.items);
  }

  function ensureMediaVariantsLoaded() {
    if (mediaFetchPromise) return;
    mediaFetchPromise = adminMediaApi
      .listMedia()
      .then((res) => {
        syncVariantsFromAssets(res.items);
      })
      .catch(() => {
        mediaFetchPromise = null;
      });
  }

  function rewriteHtml(html: string, size: "sm" | "md" | "lg" = defaultSize): string {
    return rewriteResponsiveImagesInHtml(html, size, variantsByUrl.value);
  }

  return {
    variantsByUrl,
    syncVariantsFromAssets,
    mergeUploadedAsset,
    ensureMediaVariantsLoaded,
    rewriteHtml,
    handlePreviewImageError,
  };
}
