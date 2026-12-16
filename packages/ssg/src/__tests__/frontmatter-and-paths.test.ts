import { describe, expect, test } from "bun:test";
import { parseFrontmatter } from "../frontmatter.ts";
import {
  normalizeBase,
  rewriteMarkdownLinks,
  routeToHref,
  routeToOutputFile,
  withBase,
} from "../paths.ts";

describe("parseFrontmatter", () => {
  test("parses YAML scalars and arrays at file start", () => {
    const raw = `---
title: "Quick Start"
order: 2
draft: false
tags: [cloudflare, workers]
items:
  - one
  - two
---
# Quick Start

Body text
---
Horizontal rule later`;

    const parsed = parseFrontmatter(raw);
    expect(parsed.data.title).toBe("Quick Start");
    expect(parsed.data.order).toBe(2);
    expect(parsed.data.draft).toBe(false);
    expect(parsed.data.tags).toEqual(["cloudflare", "workers"]);
    expect(parsed.data.items).toEqual(["one", "two"]);
    expect(parsed.body).toStartWith("# Quick Start");
    expect(parsed.body).toContain("Horizontal rule later");
  });

  test("ignores files without leading frontmatter", () => {
    const raw = "# Heading\n\n---\n\nText";
    const parsed = parseFrontmatter(raw);
    expect(parsed.data).toEqual({});
    expect(parsed.body).toBe(raw);
  });
});

describe("paths helpers", () => {
  test("normalizes base and prefixes local paths", () => {
    expect(normalizeBase(undefined)).toBe("/");
    expect(normalizeBase("/docs")).toBe("/docs/");
    expect(normalizeBase("docs/")).toBe("/docs/");

    expect(withBase("/docs/", "/rin-icon.png")).toBe("/docs/rin-icon.png");
    expect(withBase("/docs/", "assets/a.css")).toBe("/docs/assets/a.css");
    expect(withBase("/docs/", "https://github.com/openRin/Rin")).toBe(
      "https://github.com/openRin/Rin",
    );
    expect(withBase("/docs/", "#section")).toBe("#section");
  });

  test("maps routes to clean URLs and output files", () => {
    expect(routeToHref("/docs/", "/")).toBe("/docs/");
    expect(routeToHref("/docs/", "/guide/deploy")).toBe("/docs/guide/deploy/");
    expect(routeToOutputFile("/tmp/out", "/")).toBe("/tmp/out/index.html");
    expect(routeToOutputFile("/tmp/out", "/404")).toBe("/tmp/out/404.html");
    expect(routeToOutputFile("/tmp/out", "/guide/deploy")).toBe("/tmp/out/guide/deploy/index.html");
  });

  test("rewrites relative markdown links and root-relative images", () => {
    const input = [
      "See [Quick Start](./guide/quick-start.md#step-1) and [Arch](../architecture.md).",
      "![key](/cloudflare-api-key-cn.png)",
      "External [GitHub](https://github.com/openRin/Rin)",
    ].join("\n");

    const rewritten = rewriteMarkdownLinks(input, {
      currentRelativePath: "guide/deploy.md",
      routePrefix: "/en",
      base: "/docs/",
    });

    expect(rewritten).toContain("(/docs/en/guide/guide/quick-start/#step-1)");
    expect(rewritten).toContain("(/docs/en/architecture/)");
    expect(rewritten).toContain("(/docs/cloudflare-api-key-cn.png)");
    expect(rewritten).toContain("(https://github.com/openRin/Rin)");
  });
});
