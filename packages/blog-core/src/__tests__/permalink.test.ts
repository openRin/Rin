import { describe, expect, test } from "bun:test";
import type { PublicSiteConfig } from "@openrin/contracts/lite";
import {
  BLOG_SETTING_KEYS,
  buildEntryPath,
  DEFAULT_POST_PERMALINK_FORMAT,
  getPostPermalinkFormatFromSite,
  isReservedPageSlug,
  matchEntryPermalinkPath,
  normalizePostPermalinkFormat,
  POST_PERMALINK_FORMATS,
} from "../contracts/index.ts";

describe("post permalink presets (#649)", () => {
  const samplePost = {
    id: 42,
    slug: "hello-world",
    type: "post",
    publishedAt: "2026-04-19T08:30:00.000Z",
    updatedAt: "2026-04-20T10:00:00.000Z",
  };

  test("normalizes valid presets and falls back to default on unknown values", () => {
    for (const fmt of POST_PERMALINK_FORMATS) {
      expect(normalizePostPermalinkFormat(fmt)).toBe(fmt);
    }
    expect(normalizePostPermalinkFormat("/custom/:slug")).toBe(DEFAULT_POST_PERMALINK_FORMAT);
    expect(normalizePostPermalinkFormat("")).toBe(DEFAULT_POST_PERMALINK_FORMAT);
    expect(normalizePostPermalinkFormat(null)).toBe(DEFAULT_POST_PERMALINK_FORMAT);
  });

  test("reads format from site.publicSettings[entries.config]", () => {
    expect(getPostPermalinkFormatFromSite(undefined)).toBe("/post/:slug");
    const site = {
      publicSettings: {
        [BLOG_SETTING_KEYS.ENTRIES_CONFIG]: { postPermalinkFormat: "/:year/:month/:slug" },
      },
    } as unknown as PublicSiteConfig;
    expect(getPostPermalinkFormatFromSite(site)).toBe("/:year/:month/:slug");
  });

  test("builds canonical paths for all 5 presets and bypasses static pages", () => {
    expect(buildEntryPath(samplePost, "/post/:slug")).toBe("/post/hello-world");
    expect(buildEntryPath(samplePost, "/posts/:slug")).toBe("/posts/hello-world");
    expect(buildEntryPath(samplePost, "/post/:year/:month/:slug")).toBe(
      "/post/2026/04/hello-world",
    );
    expect(buildEntryPath(samplePost, "/:year/:month/:slug")).toBe("/2026/04/hello-world");
    expect(buildEntryPath(samplePost, "/post/:id")).toBe("/post/42");
    expect(buildEntryPath({ ...samplePost, id: undefined }, "/post/:id")).toBe("/post/hello-world");
    expect(
      buildEntryPath({ ...samplePost, type: "page", slug: "about" }, "/:year/:month/:slug"),
    ).toBe("/about");
    expect(
      buildEntryPath(
        { id: 7, slug: "你好世界", type: "post", publishedAt: "2026-12-01T00:00:00.000Z" },
        "/post/:year/:month/:slug",
      ),
    ).toBe("/post/2026/12/你好世界");
  });

  test("matches valid post/page paths and rejects reserved roots, bad dates, and malformed encoding", () => {
    expect(matchEntryPermalinkPath("/post/hello-world")).toEqual({
      type: "post",
      lookup: "hello-world",
      decodedPath: "/post/hello-world",
    });
    expect(matchEntryPermalinkPath("/posts/hello-world")).toEqual({
      type: "post",
      lookup: "hello-world",
      decodedPath: "/posts/hello-world",
    });
    expect(matchEntryPermalinkPath("/post/2026/04/hello-world")).toEqual({
      type: "post",
      lookup: "hello-world",
      decodedPath: "/post/2026/04/hello-world",
    });
    expect(matchEntryPermalinkPath("/2026/04/hello-world")).toEqual({
      type: "post",
      lookup: "hello-world",
      decodedPath: "/2026/04/hello-world",
    });
    expect(matchEntryPermalinkPath("/post/42")).toEqual({
      type: "post",
      lookup: "42",
      decodedPath: "/post/42",
    });
    expect(matchEntryPermalinkPath("/post/%E4%BD%A0%E5%A5%BD")).toEqual({
      type: "post",
      lookup: "你好",
      decodedPath: "/post/你好",
    });
    expect(matchEntryPermalinkPath("/about")).toEqual({
      type: "page",
      lookup: "about",
      decodedPath: "/about",
    });

    for (const reserved of [
      "/admin",
      "/api",
      "/archive",
      "/tags",
      "/categories",
      "/moments",
      "/friends",
      "/search",
      "/rss.xml",
      "/sitemap.xml",
      "/sitemap.xsl",
      "/robots.txt",
      "/post",
      "/posts",
    ]) {
      expect(matchEntryPermalinkPath(reserved)).toBeNull();
    }
    expect(matchEntryPermalinkPath("/2026/13/hello")).toBeNull();
    expect(matchEntryPermalinkPath("/2026/00/hello")).toBeNull();
    expect(matchEntryPermalinkPath("/1899/04/hello")).toBeNull();
    expect(matchEntryPermalinkPath("/post/%E0%A4%A")).toBeNull();
    expect(matchEntryPermalinkPath("/a/b")).toBeNull();
  });

  test("isReservedPageSlug flags reserved root segments case-insensitively", () => {
    expect(isReservedPageSlug("admin")).toBe(true);
    expect(isReservedPageSlug(" API ")).toBe(true);
    expect(isReservedPageSlug("sitemap.xml")).toBe(true);
    expect(isReservedPageSlug("about")).toBe(false);
    expect(isReservedPageSlug("wordpress-js-zhuanyi")).toBe(false);
    expect(isReservedPageSlug("")).toBe(false);
  });
});
