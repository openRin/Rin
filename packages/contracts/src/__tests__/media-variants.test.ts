import { describe, expect, test } from "bun:test";
import {
  buildMediaVariantsLookup,
  buildVariantStorageKey,
  getFallbackPresetsForWidth,
  isCompressibleImageMime,
  isTransformableBlobUrl,
  lookupVariantsForUrl,
  needsThumbnailGeneration,
  pickPresetForWidth,
  resolveImageSource,
  rewriteResponsiveImagesInHtml,
  selectTargetPresetsForDimensions,
} from "../media-variants.ts";

describe("media-variants helpers", () => {
  test("buildVariantStorageKey and pickPresetForWidth", () => {
    expect(buildVariantStorageKey("uploads/2026/12/a.png", "sm")).toBe(
      "_variants/uploads/2026/12/a.png/sm.webp",
    );
    expect(buildVariantStorageKey("/uploads/a.png", "lg")).toBe("_variants/uploads/a.png/lg.webp");
    expect(pickPresetForWidth(160)).toBe("sm");
    expect(pickPresetForWidth(320)).toBe("sm");
    expect(pickPresetForWidth(500)).toBe("md");
    expect(pickPresetForWidth(768)).toBe("md");
    expect(pickPresetForWidth(1200)).toBe("lg");
  });

  test("selectTargetPresetsForDimensions filters presets by source width", () => {
    expect(selectTargetPresetsForDimensions(200).map((p) => p.preset)).toEqual(["sm"]);
    expect(selectTargetPresetsForDimensions(200).map((p) => p.targetWidth)).toEqual([200]);
    expect(selectTargetPresetsForDimensions(600).map((p) => p.preset)).toEqual(["sm", "md"]);
    expect(selectTargetPresetsForDimensions(2000).map((p) => p.preset)).toEqual(["sm", "md", "lg"]);
  });

  test("isCompressibleImageMime and isTransformableBlobUrl", () => {
    expect(isCompressibleImageMime("image/png")).toBe(true);
    expect(isCompressibleImageMime("image/jpeg; charset=utf-8")).toBe(true);
    expect(isCompressibleImageMime("image/gif")).toBe(false);
    expect(isCompressibleImageMime("image/gif", { allowAnimated: true })).toBe(true);
    expect(isCompressibleImageMime("image/svg+xml")).toBe(false);

    expect(isTransformableBlobUrl("/blob/uploads/2026/12/test.png")).toBe(true);
    expect(isTransformableBlobUrl("https://cdn.example.com/blob/uploads/test.webp")).toBe(true);
    expect(isTransformableBlobUrl("/blob/uploads/anim.gif")).toBe(true);
    expect(isTransformableBlobUrl("/blob/uploads/icon.svg")).toBe(false);
    expect(isTransformableBlobUrl("/blob/_variants/uploads/test.png/sm.webp")).toBe(false);
    expect(isTransformableBlobUrl("/blob/uploads/test.png?w=320")).toBe(false);
    expect(isTransformableBlobUrl("https://external.example.com/img.png")).toBe(false);
  });

  test("resolveImageSource prefers explicit variants, falls back to ?w= for /blob/, and passes through full/external", () => {
    const variants = [
      {
        id: 2,
        assetId: 1,
        preset: "lg" as const,
        width: 1440,
        height: 900,
        key: "_variants/a/lg.webp",
        url: "/blob/_variants/a/lg.webp",
        mimeType: "image/webp",
        sizeBytes: 50000,
        createdAt: "2026-12-16T00:00:00Z",
      },
      {
        id: 1,
        assetId: 1,
        preset: "sm" as const,
        width: 320,
        height: 200,
        key: "_variants/a/sm.webp",
        url: "/blob/_variants/a/sm.webp",
        mimeType: "image/webp",
        sizeBytes: 8000,
        createdAt: "2026-12-16T00:00:00Z",
      },
    ];

    const withVariants = resolveImageSource("/blob/a.png", { size: "sm", variants });
    expect(withVariants.src).toBe("/blob/_variants/a/sm.webp");
    expect(withVariants.srcset).toBe(
      "/blob/_variants/a/sm.webp 320w, /blob/_variants/a/lg.webp 1440w",
    );
    expect(withVariants.originalSrc).toBe("/blob/a.png");

    const blobFallback = resolveImageSource("/blob/a.png", { size: "md" });
    expect(blobFallback.src).toBe("/blob/a.png?w=768");
    expect(blobFallback.srcset).toContain("/blob/a.png?w=320 320w");
    expect(blobFallback.srcset).toContain("/blob/a.png?w=1440 1440w");
    expect(blobFallback.originalSrc).toBe("/blob/a.png");

    const full = resolveImageSource("/blob/a.png", { size: "full", variants });
    expect(full.src).toBe("/blob/a.png");
    expect(full.srcset).toBeUndefined();
  });

  test("rewriteResponsiveImagesInHtml rewrites /blob/ img tags idempotently", () => {
    const html =
      '<p><img src="/blob/uploads/photo.png" alt="pic"></p><p><img src="https://other.com/a.jpg" alt="ext"></p>';
    const rewritten = rewriteResponsiveImagesInHtml(html, "lg");
    expect(rewritten).toContain('src="/blob/uploads/photo.png?w=1440"');
    expect(rewritten).toContain('data-rin-original-src="/blob/uploads/photo.png"');
    expect(rewritten).toContain(
      'srcset="/blob/uploads/photo.png?w=768 768w, /blob/uploads/photo.png?w=1440 1440w"',
    );
    expect(rewritten).toContain('loading="lazy"');
    expect(rewritten).toContain('<img src="https://other.com/a.jpg" alt="ext">');
    // Idempotent on second run
    expect(rewriteResponsiveImagesInHtml(rewritten, "lg")).toBe(rewritten);
  });

  test("getFallbackPresetsForWidth cascades presets down to smaller sizes", () => {
    expect(getFallbackPresetsForWidth(160)).toEqual(["sm"]);
    expect(getFallbackPresetsForWidth(320)).toEqual(["sm"]);
    expect(getFallbackPresetsForWidth(500)).toEqual(["md", "sm"]);
    expect(getFallbackPresetsForWidth(768)).toEqual(["md", "sm"]);
    expect(getFallbackPresetsForWidth(1440)).toEqual(["lg", "md", "sm"]);
  });

  test("lookupVariantsForUrl and rewriteResponsiveImagesInHtml support custom S3 hosts and /blob/ variants", () => {
    const s3Url = "https://cdn.example.com/uploads/2026/12/shot.png";
    const blobUrl = "/blob/uploads/2026/12/local.png";
    const lookup = buildMediaVariantsLookup([
      {
        url: s3Url,
        variants: [
          {
            id: 1,
            assetId: 10,
            preset: "sm",
            width: 320,
            height: 180,
            key: "_variants/uploads/2026/12/shot.png/sm.webp",
            url: "https://cdn.example.com/_variants/uploads/2026/12/shot.png/sm.webp",
            mimeType: "image/webp",
            sizeBytes: 4000,
            createdAt: "2026-12-16T00:00:00Z",
          },
          {
            id: 2,
            assetId: 10,
            preset: "md",
            width: 768,
            height: 432,
            key: "_variants/uploads/2026/12/shot.png/md.webp",
            url: "https://cdn.example.com/_variants/uploads/2026/12/shot.png/md.webp",
            mimeType: "image/webp",
            sizeBytes: 12000,
            createdAt: "2026-12-16T00:00:00Z",
          },
        ],
      },
      {
        url: `https://blog.example${blobUrl}`,
        variants: [
          {
            id: 3,
            assetId: 11,
            preset: "sm",
            width: 320,
            height: 240,
            key: "_variants/uploads/2026/12/local.png/sm.webp",
            url: "/blob/_variants/uploads/2026/12/local.png/sm.webp",
            mimeType: "image/webp",
            sizeBytes: 3000,
            createdAt: "2026-12-16T00:00:00Z",
          },
        ],
      },
    ]);

    expect(lookupVariantsForUrl(s3Url, lookup)?.length).toBe(2);
    expect(lookupVariantsForUrl(blobUrl, lookup)?.length).toBe(1);

    const html = `<p><img src="${s3Url}" alt="s3"></p><p><img src="${blobUrl}" alt="local"></p>`;
    const rewritten = rewriteResponsiveImagesInHtml(html, "lg", lookup);
    expect(rewritten).toContain(
      'src="https://cdn.example.com/_variants/uploads/2026/12/shot.png/md.webp"',
    );
    expect(rewritten).toContain(`data-rin-original-src="${s3Url}"`);
    expect(rewritten).toContain(
      'srcset="https://cdn.example.com/_variants/uploads/2026/12/shot.png/sm.webp 320w, https://cdn.example.com/_variants/uploads/2026/12/shot.png/md.webp 768w"',
    );
    expect(rewritten).toContain('src="/blob/_variants/uploads/2026/12/local.png/sm.webp"');
    expect(rewritten).toContain(`data-rin-original-src="${blobUrl}"`);
    expect(rewriteResponsiveImagesInHtml(rewritten, "lg", lookup)).toBe(rewritten);
  });

  test("needsThumbnailGeneration skips assets with variants, non-compressible mimes, or width <= 320px", () => {
    expect(needsThumbnailGeneration({ mimeType: "image/png", width: null, variants: [] })).toBe(
      true,
    );
    expect(needsThumbnailGeneration({ mimeType: "image/png", width: 800, variantCount: 0 })).toBe(
      true,
    );
    expect(
      needsThumbnailGeneration({ mimeType: "application/octet-stream", width: undefined }),
    ).toBe(true);
    expect(needsThumbnailGeneration({ mimeType: "image/png", width: 128, variants: [] })).toBe(
      false,
    );
    expect(needsThumbnailGeneration({ mimeType: "image/png", width: 320, variantCount: 0 })).toBe(
      false,
    );
    expect(needsThumbnailGeneration({ mimeType: "image/png", width: 1200, variants: [{}] })).toBe(
      false,
    );
    expect(needsThumbnailGeneration({ mimeType: "image/gif", width: 800 })).toBe(false);
    expect(
      needsThumbnailGeneration({ mimeType: "image/gif", width: 800 }, { allowAnimated: true }),
    ).toBe(true);
    expect(
      needsThumbnailGeneration(
        { mimeType: "image/gif", width: 320, variants: [] },
        { allowAnimated: true },
      ),
    ).toBe(false);
    expect(
      needsThumbnailGeneration(
        { mimeType: "image/gif", width: 800, variants: [{}] },
        { allowAnimated: true },
      ),
    ).toBe(false);
    expect(needsThumbnailGeneration({ mimeType: "image/svg+xml", width: 800 })).toBe(false);
  });
});
