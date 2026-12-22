import { describe, expect, test } from "bun:test";
import { buildUpsertEntryPayload } from "../admin/entry-editor-helpers.ts";
import { buildPublicEntryHref } from "../server/entry-meta.ts";

describe("entry page type and path alias (#787)", () => {
  test("buildUpsertEntryPayload preserves page type and trimmed alias slug", () => {
    const payload = buildUpsertEntryPayload({
      slug: "  wordpress-js-zhuanyi  ",
      type: "page",
      status: "published",
      pinned: false,
      listed: true,
      coverImage: "",
      tagsText: "",
      translations: [
        {
          locale: "zh-CN",
          title: "JS 转义工具",
          summary: "",
          aiSummary: "",
          contentMd: "Hello page",
        },
      ],
    });
    expect(payload.type).toBe("page");
    expect(payload.slug).toBe("wordpress-js-zhuanyi");
    expect(payload.listed).toBe(true);
  });

  test("buildPublicEntryHref resolves page alias at root path without date prefix", () => {
    expect(
      buildPublicEntryHref({
        entryId: 42,
        status: "published",
        slug: "wordpress-js-zhuanyi",
        type: "page",
        publishedAt: "2026-06-15T00:00:00.000Z",
        permalinkFormat: "/:year/:month/:slug",
        activeLocale: "zh-CN",
        defaultLocale: "zh-CN",
      }),
    ).toBe("/wordpress-js-zhuanyi");

    expect(
      buildPublicEntryHref({
        entryId: 42,
        status: "published",
        slug: "about",
        type: "page",
        publishedAt: "2026-06-15T00:00:00.000Z",
        permalinkFormat: "/post/:year/:month/:slug",
        activeLocale: "en",
        defaultLocale: "zh-CN",
      }),
    ).toBe("/en/about");

    expect(
      buildPublicEntryHref({
        entryId: 42,
        status: "published",
        slug: "about",
        type: "post",
        publishedAt: "2026-06-15T00:00:00.000Z",
        permalinkFormat: "/:year/:month/:slug",
        activeLocale: "zh-CN",
        defaultLocale: "zh-CN",
      }),
    ).toBe("/2026/06/about");
  });
});
