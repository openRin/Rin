import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createTranslator } from "@openrin/i18n";
import { renderHtmlDocument } from "@openrin/jsx";
import themeClassic from "../index.ts";
import type { MomentDTO } from "../types.ts";

function makeMoment(id: number, mediaCount: number, avatar: string | null = null): MomentDTO {
  return {
    id,
    authorId: 1,
    authorName: "Alice",
    authorAvatar: avatar,
    contentMd: `Moment ${id}`,
    renderedHtml: `<p>Moment ${id}</p>`,
    media: Array.from({ length: mediaCount }, (_, idx) => `https://img.example/${id}-${idx}.webp`),
    createdAt: "2026-12-19T08:30:00.000Z",
    updatedAt: "2026-12-19T08:30:00.000Z",
  };
}

describe("theme-classic Moments WeChat feed & pagination", () => {
  test("renders unified feed card, square-rounded avatar fallback, adaptive media grids, lightbox, prose enhancer, and pagination", async () => {
    const t = createTranslator("en");
    const site = {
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
    };

    const html = await renderHtmlDocument(
      themeClassic.pages.Moments!({
        model: {
          site: site as never,
          moments: [
            makeMoment(1, 1, "https://img.example/avatar.webp"),
            makeMoment(2, 2),
            makeMoment(3, 4),
            makeMoment(4, 3),
          ],
          total: 45,
          page: 2,
          pageSize: 20,
        },
        slots: {},
        render: { origin: "https://rin.example", pathname: "/moments/page/2" },
      }),
    );

    expect(html).toContain("classic-moments-feed");
    expect(html).toContain("classic-moment-item");
    expect(html).toContain("data-rin-lightbox-group");
    expect(html).toContain("classic-moment-avatar");
    expect(html).toContain("https://img.example/avatar.webp");
    expect(html).toContain("<span>A</span>");
    expect(html).toContain('data-layout="single"');
    expect(html).toContain('data-layout="two"');
    expect(html).toContain('data-layout="three"');
    expect(html).toContain("data-rin-lightbox-target");
    expect(html).toContain("data-rin-prose-enhance");
    expect(html).toContain("classic-pagination");
    expect(html).toContain('href="/moments"');
    expect(html).toContain('href="/moments/page/3"');
  });

  test("preserves aspect ratio for tall markdown images in moments prose (#857)", () => {
    const momentsLess = readFileSync(resolve(import.meta.dir, "../styles/_moments.less"), "utf8");
    const proseImgMatch = momentsLess.match(
      /\.classic-moment-prose\s*\{[\s\S]*?img:not\(\[data-rin-inline="1"\]\)\s*\{([\s\S]*?)\}/,
    );
    expect(proseImgMatch).not.toBeNull();
    const proseImgBlock = proseImgMatch?.[1] ?? "";
    expect(proseImgBlock).toContain("width: auto;");
    expect(proseImgBlock).toContain("height: auto;");
    expect(proseImgBlock).toContain("max-width: min(16rem, 100%);");
    expect(proseImgBlock).toContain("max-height: 18rem;");
  });
});
