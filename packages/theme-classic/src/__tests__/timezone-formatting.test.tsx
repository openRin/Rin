import { describe, expect, test } from "bun:test";
import { formatDateInTz, formatDateTimeInTz } from "@openrin/blog-core/format-time";
import { createTranslator } from "@openrin/i18n";
import { renderHtmlDocument } from "@openrin/jsx";
import { resolveThemeSettings, type ThemeSiteViewModel } from "@openrin/theme-sdk";
import { FeedCard } from "../components/FeedCard.tsx";
import themeClassic from "../index.ts";
import { themeClassicSettingsSchema } from "../settings.ts";

function createSite(overrides: Partial<ThemeSiteViewModel> & { timezone?: string } = {}) {
  return {
    siteName: "Rin",
    siteDescription: "",
    siteAvatar: "",
    initialized: true,
    embeddedAdminEnabled: false,
    locale: "en" as const,
    defaultLocale: "en" as const,
    enabledLocales: ["en" as const],
    localeLinks: [],
    navItems: [],
    modules: { moments: true, tags: true },
    themeSettings: resolveThemeSettings(themeClassicSettingsSchema, {}),
    t: createTranslator("en"),
    ...overrides,
  };
}

describe("theme-classic timezone formatting", () => {
  test("formatDateTimeInTz and formatDateInTz shift UTC midnight in Asia/Shanghai", () => {
    expect(formatDateTimeInTz("2026-12-19T16:30:00.000Z", "Asia/Shanghai")).toBe(
      "2026-12-20 00:30",
    );
    expect(formatDateInTz("2026-12-19T16:30:00.000Z", "Asia/Shanghai")).toBe("2026-12-20");
    expect(formatDateTimeInTz("2026-12-19 16:00:00", "Asia/Shanghai")).toBe("2026-12-20 00:00");
    expect(formatDateInTz("2026-12-19T16:30:00.000Z", "Invalid/Zone")).toBe("2026-12-19");
    expect(formatDateTimeInTz("bad", "Asia/Shanghai")).toBe("bad");
  });

  test("Moments formats createdAt in site timezone while preserving raw ISO datetime", async () => {
    const html = await renderHtmlDocument(
      themeClassic.pages.Moments!({
        model: {
          site: createSite({ timezone: "Asia/Shanghai" }) as never,
          moments: [
            {
              id: 1,
              authorId: 1,
              authorName: "Alice",
              authorAvatar: null,
              contentMd: "Hello",
              renderedHtml: "<p>Hello</p>",
              media: [],
              createdAt: "2026-12-19T16:30:00.000Z",
              updatedAt: "2026-12-19T16:30:00.000Z",
            },
          ],
          total: 1,
          page: 1,
          pageSize: 20,
        },
        slots: {},
        render: { origin: "https://rin.example", pathname: "/moments" },
      }),
    );

    expect(html).toContain(
      '<time datetime="2026-12-19T16:30:00.000Z" class="classic-moment-time">2026-12-20 00:30</time>',
    );
  });

  test("FeedCard and Entry format publishedAt/updatedAt dates across UTC midnight", async () => {
    const site = createSite({ timezone: "Asia/Shanghai" }) as unknown as ThemeSiteViewModel;
    const cardHtml = await renderHtmlDocument(
      FeedCard({
        site,
        variant: "default",
        entry: {
          id: 1,
          slug: "midnight",
          type: "post",
          status: "published",
          pinned: false,
          listed: true,
          coverImage: null,
          publishedAt: "2026-12-19T16:30:00.000Z",
          updatedAt: "2026-12-20T16:30:00.000Z",
          author: { id: 1, username: "alice", displayName: "Alice", avatarUrl: null },
          tags: [],
          locale: "en",
          requestedLocale: "en",
          isFallbackLocale: false,
          availableLocales: ["en"],
          title: "Midnight Post",
          summary: "",
          aiSummary: null,
          readingTimeMinutes: 1,
        },
      }),
    );

    expect(cardHtml).toContain('datetime="2026-12-19T16:30:00.000Z"');
    expect(cardHtml).toContain("2026-12-20</time>");
    expect(cardHtml).toContain('datetime="2026-12-20T16:30:00.000Z"');
    expect(cardHtml).toContain("2026-12-21</time>");

    const entryHtml = await renderHtmlDocument(
      themeClassic.pages.Entry!({
        model: {
          site,
          entry: {
            id: 1,
            slug: "midnight",
            type: "post",
            status: "published",
            pinned: false,
            listed: true,
            coverImage: null,
            publishedAt: "2026-12-19T16:30:00.000Z",
            updatedAt: "2026-12-20T16:30:00.000Z",
            author: { id: 1, username: "alice", displayName: "Alice", avatarUrl: null },
            tags: [],
            locale: "en",
            requestedLocale: "en",
            isFallbackLocale: false,
            availableLocales: ["en"],
            title: "Midnight Post",
            summary: "",
            aiSummary: null,
            readingTimeMinutes: 1,
            contentMd: "Body",
            renderedHtml: "<p>Body</p>",
            toc: [],
            features: { hasCode: false, hasMath: false, hasMermaid: false, hasImages: false },
            renderVersion: 1,
            renderMode: "edge-fallback",
          },
          stats: { entryId: 1, pv: 0, uv: 0 },
          comments: [],
        },
        slots: {},
        render: { origin: "https://rin.example", pathname: "/post/midnight" },
      }),
    );

    expect(entryHtml).toContain('datetime="2026-12-19T16:30:00.000Z"');
    expect(entryHtml).toContain("2026-12-20</time>");
    expect(entryHtml).toContain('datetime="2026-12-20T16:30:00.000Z"');
    expect(entryHtml).toContain("2026-12-21</time>");
  });
});
