import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { clearCache } from "@openrin/admin-runtime";
import type { MediaAssetDTO } from "@openrin/contracts";
import { adminMediaApi } from "../lib/media-api.ts";

function makeAsset(id: number): MediaAssetDTO {
  return {
    id,
    key: `uploads/2026/12/asset-${id}.png`,
    url: `/blob/uploads/2026/12/asset-${id}.png`,
    mimeType: "image/png",
    sizeBytes: 128,
    width: 64,
    height: 64,
    blurhash: null,
    storageBackend: "r2",
    uploaderId: 1,
    createdAt: "2026-12-28T00:00:00.000Z",
    referenceCount: 0,
    references: [],
    categories: [],
    variants: [],
  };
}

describe("adminMediaApi.listMedia", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    clearCache();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    clearCache();
  });

  test("fetches all remaining pages when total exceeds the initial 200 items", async () => {
    const allAssets = Array.from({ length: 450 }, (_, idx) => makeAsset(450 - idx));
    const requestedUrls: string[] = [];

    globalThis.fetch = (async (input: string | URL | Request) => {
      const rawUrl =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      requestedUrls.push(rawUrl);
      const parsed = new URL(rawUrl, "https://rin.example");
      const limit = Number(parsed.searchParams.get("limit") ?? "200");
      const offset = Number(parsed.searchParams.get("offset") ?? "0");
      const items = allAssets.slice(offset, offset + limit);
      return new Response(JSON.stringify({ items, total: allAssets.length }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    const result = await adminMediaApi.listMedia(true);
    expect(result.total).toBe(450);
    expect(result.items).toHaveLength(450);
    expect(result.items[0]?.id).toBe(450);
    expect(result.items[449]?.id).toBe(1);
    expect(requestedUrls).toEqual([
      "/api/v1/admin/media",
      "/api/v1/admin/media?limit=200&offset=200",
      "/api/v1/admin/media?limit=200&offset=400",
    ]);
  });

  test("deduplicates overlapping items if list shifts between page requests and stops on single page", async () => {
    const requestedUrls: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request) => {
      const rawUrl =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      requestedUrls.push(rawUrl);
      return new Response(
        JSON.stringify({ items: [makeAsset(3), makeAsset(2), makeAsset(1)], total: 3 }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    const result = await adminMediaApi.listMedia(true);
    expect(result.items.map((item) => item.id)).toEqual([3, 2, 1]);
    expect(requestedUrls).toEqual(["/api/v1/admin/media"]);
  });
});
