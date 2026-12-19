import { describe, expect, test } from "bun:test";
import { createTranslator } from "@openrin/i18n";
import { renderHtmlDocument } from "@openrin/jsx";
import { FeedCard } from "../components/FeedCard.tsx";
import themeClassic from "../index.ts";
import type { EntrySummaryDTO, MomentDTO } from "../types.ts";

const VALID_BLURHASH = "LEHV6nWB2yk8pyo0adR*.7kCMdnj";

function makeSite(blurhashEnabled?: boolean) {
  const t = createTranslator("en");
  return {
    siteName: "Rin",
    siteDescription: "",
    siteAvatar: "",
    siteFavicon: "",
    locale: "en" as const,
    defaultLocale: "en" as const,
    enabledLocales: ["en" as const],
    i18n: {
      defaultLocale: "en" as const,
      enabledLocales: ["en" as const],
      showUntranslatedInList: false,
    },
    modules: { moments: true },
    themeSettings: {},
    navItems: [],
    localeLinks: [],
    t,
    initialized: true,
    embeddedAdminEnabled: false,
    footerHtml: "",
    siteHead: "",
    pageSize: 10,
    cacheEpoch: 1,
    ...(blurhashEnabled !== undefined ? { blurhashEnabled } : {}),
  };
}

function makeEntry(): EntrySummaryDTO {
  return {
    id: 1,
    slug: "blurhash-post",
    type: "post",
    status: "published",
    pinned: false,
    listed: true,
    coverImage: "https://img.example/cover.webp",
    coverBlurhash: VALID_BLURHASH,
    publishedAt: "2026-12-19T08:00:00.000Z",
    updatedAt: "2026-12-19T08:00:00.000Z",
    author: { id: 1, username: "alice", displayName: "Alice", avatarUrl: null },
    tags: [],
    locale: "en",
    requestedLocale: "en",
    isFallbackLocale: false,
    availableLocales: ["en"],
    title: "BlurHash Post",
    summary: "Summary",
    aiSummary: null,
    readingTimeMinutes: 1,
  };
}

describe("theme-classic native BlurHash cover & moments", () => {
  test("FeedCard emits data-rin-blurhash and cover mode when enabled, omits when disabled", async () => {
    const enabledHtml = await renderHtmlDocument(
      FeedCard({ entry: makeEntry(), site: makeSite(true) as never, variant: "default" }),
    );
    expect(enabledHtml).toContain(`data-rin-blurhash="${VALID_BLURHASH}"`);
    expect(enabledHtml).toContain('data-rin-blurhash-mode="cover"');

    const disabledHtml = await renderHtmlDocument(
      FeedCard({ entry: makeEntry(), site: makeSite(false) as never, variant: "default" }),
    );
    expect(disabledHtml).not.toContain("data-rin-blurhash");
    expect(disabledHtml).not.toContain("data-rin-blurhash-mode");
  });

  test("Moments emits BlurHash attributes per media cell respecting blurhashEnabled", async () => {
    const url = "https://img.example/m1.webp";
    const moment: MomentDTO = {
      id: 1,
      authorId: 1,
      authorName: "Alice",
      authorAvatar: null,
      contentMd: "Hello",
      renderedHtml: "<p>Hello</p>",
      media: [url, "https://img.example/m2.webp"],
      mediaBlurhashes: { [url]: VALID_BLURHASH },
      createdAt: "2026-12-19T08:30:00.000Z",
      updatedAt: "2026-12-19T08:30:00.000Z",
    };

    const enabledHtml = await renderHtmlDocument(
      themeClassic.pages.Moments!({
        model: { site: makeSite(true) as never, moments: [moment], total: 1 },
        slots: {},
        render: { origin: "https://rin.example", pathname: "/moments" },
      }),
    );
    expect(enabledHtml).toContain(`data-rin-blurhash="${VALID_BLURHASH}"`);
    expect(enabledHtml).toContain('data-rin-blurhash-mode="cover"');

    const disabledHtml = await renderHtmlDocument(
      themeClassic.pages.Moments!({
        model: { site: makeSite(false) as never, moments: [moment], total: 1 },
        slots: {},
        render: { origin: "https://rin.example", pathname: "/moments" },
      }),
    );
    expect(disabledHtml).not.toContain("data-rin-blurhash");
  });
});
