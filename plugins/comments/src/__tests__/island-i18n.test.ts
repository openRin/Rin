import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { SupportedLocale } from "@openrin/contracts/lite";
import type { I18nKey } from "@openrin/i18n";
import { renderNode } from "@openrin/jsx";
import { loadCommentsPublicTranslator } from "../i18n/island-async.ts";
import { StaticComments } from "../ssr/StaticComments.tsx";

const LOCALES: readonly SupportedLocale[] = ["zh-CN", "zh-TW", "en", "ja"];
const SRC_DIR = resolve(import.meta.dir, "..");

function extractIslandKeys(files: readonly string[]): string[] {
  const keys = new Set<string>();
  const re = /\bt\(\s*["']([a-zA-Z0-9_-]+\.[a-zA-Z0-9_.-]+)["']/g;
  for (const rel of files) {
    const text = readFileSync(resolve(SRC_DIR, rel), "utf8");
    for (const match of text.matchAll(re)) {
      if (match[1]) keys.add(match[1]);
    }
  }
  return [...keys].sort();
}

describe("comments plugin standalone island i18n & SSR markup", () => {
  test("loadCommentsPublicTranslator resolves every comments island key across all 4 locales", async () => {
    const keys = extractIslandKeys(["island.ts", "island/island-dom.ts"]);
    expect(keys).toContain("comments.submit");
    expect(keys).toContain("comments.turnstileRequired");
    expect(keys.some((k) => k.startsWith("friends."))).toBe(false);

    for (const locale of LOCALES) {
      const t = await loadCommentsPublicTranslator(locale);
      const unresolved = keys.filter((k) => t(k as I18nKey) === k);
      expect(unresolved).toEqual([]);
    }
  });

  test("StaticComments renders low-specificity themeable comment structure without .rin-surface", async () => {
    const t = await loadCommentsPublicTranslator("en");
    const html = renderNode(
      StaticComments({
        entryId: 1,
        locale: "en",
        t,
        comments: [
          {
            id: 1,
            entryId: 1,
            parentId: null,
            authorName: "Alice",
            authorAvatar: null,
            authorWebsite: null,
            isRegisteredUser: true,
            content: "Root comment",
            status: "approved",
            createdAt: "2026-01-01T10:00:00.000Z",
          },
          {
            id: 2,
            entryId: 1,
            parentId: 1,
            authorName: "Bob",
            authorAvatar: null,
            authorWebsite: null,
            isRegisteredUser: false,
            content: "Reply comment",
            status: "approved",
            createdAt: "2026-01-01T11:00:00.000Z",
          },
        ],
        renderIsland: () => null,
      }),
    );

    expect(html).toContain('class="rin-comments-heading-icon"');
    expect(html).toContain('<h2 class="rin-comments-heading-title">');
    expect(html).toContain(
      '<ol data-rin-static-comments="" data-rin-comment-sort="newest" class="rin-comment-list">',
    );
    expect(html).toContain('<article class="rin-comment-card">');
    expect(html).toContain('<div class="rin-comment-header">');
    expect(html).toContain('<div class="rin-comment-author-meta">');
    expect(html).toContain("rin-comment-author-name");
    expect(html).toContain("rin-comment-time");
    expect(html).toContain('<div class="rin-comment-header-actions">');
    expect(html).toContain('<ol data-rin-comment-replies="" class="rin-comment-replies">');
    expect(html).toContain('<p class="rin-comment-body" data-rin-comment-body="">');
    expect(html).toContain('class="rin-comment-reply-icon"');
    expect(html).not.toContain("rin-surface");

    const css = readFileSync(resolve(SRC_DIR, "styles.less"), "utf8");
    expect(css).toContain(
      "padding-left: var(--rin-comment-meta-indent, var(--rin-comment-body-indent, 2rem));",
    );
  });
});
