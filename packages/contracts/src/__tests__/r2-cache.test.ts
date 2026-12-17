import { describe, expect, test } from "bun:test";
import {
  buildR2CacheControl,
  DEFAULT_R2_CACHE_CONFIG,
  normalizeR2CacheConfig,
} from "../r2-cache.ts";

describe("r2-cache config and Cache-Control builder", () => {
  test("default HTML policy omits max-age", () => {
    const htmlHeader = buildR2CacheControl(DEFAULT_R2_CACHE_CONFIG.html, "no-cache");
    expect(htmlHeader).toBe("no-cache");
    expect(htmlHeader).not.toContain("max-age");
    expect(buildR2CacheControl(DEFAULT_R2_CACHE_CONFIG.feeds, "no-cache")).toBe(
      "public, max-age=300, s-maxage=600",
    );
    expect(buildR2CacheControl(DEFAULT_R2_CACHE_CONFIG.media, "no-cache")).toBe(
      "public, max-age=31536000, immutable",
    );
  });

  test("normalizes bounds and strips control chars from customHeader", () => {
    const cfg = normalizeR2CacheConfig({
      html: { policy: "revalidate", sMaxAge: 120, staleWhileRevalidate: 600 },
      feeds: { policy: "public", maxAge: -10, sMaxAge: 999999999 },
      media: { policy: "custom", customHeader: "public, max-age=3600\r\nX-Evil: 1" },
    });
    expect(buildR2CacheControl(cfg.html, "no-cache")).toBe(
      "public, no-cache, s-maxage=120, stale-while-revalidate=600",
    );
    expect(buildR2CacheControl(cfg.feeds, "no-cache")).toBe(
      "public, max-age=300, s-maxage=31536000",
    );
    expect(buildR2CacheControl(cfg.media, "no-cache")).toBe("public, max-age=3600X-Evil: 1");
    expect(buildR2CacheControl({ policy: "no-store" }, "no-cache")).toBe("no-store");
  });
});
