import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildStaticSite } from "../builder.ts";
import { createDocsSite } from "../docs/index.ts";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("createDocsSite + buildStaticSite", () => {
  test("builds multi-version bilingual docs site with Less tokens and search JSON", async () => {
    const root = mkdtempSync(join(tmpdir(), "rin-ssg-test-"));
    tempDirs.push(root);

    const v1Zh = join(root, "content/v1/zh_CN/guide");
    const v1En = join(root, "content/v1/en_US/guide");
    const v0Zh = join(root, "content/v0/zh/guide");
    const pubDir = join(root, "public");
    const outDir = join(root, "dist");

    mkdirSync(v1Zh, { recursive: true });
    mkdirSync(v1En, { recursive: true });
    mkdirSync(v0Zh, { recursive: true });
    mkdirSync(pubDir, { recursive: true });

    writeFileSync(join(pubDir, "rin-icon.png"), "png");
    writeFileSync(
      join(v1Zh, "quick-start.md"),
      "# 快速开始\n\n介绍段落。\n\n## 安装\n\n运行安装命令即可启动。\n\n```bash\nbun install\n```\n\n## 架构\n\n```mermaid\nflowchart LR\n  A[Client] --> B[Worker]\n```\n",
    );
    writeFileSync(
      join(v1En, "quick-start.md"),
      "# Quick Start\n\n## Install\n\n```bash\nbun install\n```\n",
    );
    writeFileSync(join(root, "content/v0/zh/index.md"), "---\npageType: home\n---\n");
    writeFileSync(join(v0Zh, "deploy.mdx"), "# 旧版部署\n\n![img](/rin-icon.png)\n");

    const site = createDocsSite({
      title: "Rin",
      outDir,
      base: "/docs/",
      publicDir: pubDir,
      icon: "/rin-icon.png",
      defaultVersion: "v1",
      defaultLocale: "zh",
      versions: [
        {
          id: "v1",
          label: "v1 (Latest)",
          rootDir: join(root, "content/v1"),
          landing: true,
          locales: [
            {
              id: "zh",
              label: "简体中文",
              dir: "zh_CN",
              landing: {
                title: "Rin",
                tagline: "边缘博客",
                actions: [{ text: "快速开始", link: "/guide/quick-start" }],
                features: [{ title: "Fast", description: "Edge SSR" }],
              },
            },
            {
              id: "en",
              label: "English",
              dir: "en_US",
              landing: {
                title: "Rin",
                tagline: "Edge Blog",
                actions: [{ text: "Quick Start", link: "/en/guide/quick-start" }],
                features: [{ title: "Fast", description: "Edge SSR" }],
              },
            },
          ],
        },
        {
          id: "v0",
          label: "v0 (Legacy)",
          rootDir: join(root, "content/v0"),
          isLegacy: true,
          landing: false,
          locales: [{ id: "zh", label: "简体中文", dir: "zh" }],
        },
      ],
    });

    const report = await buildStaticSite(site);
    expect(report.pageCount).toBe(7);
    expect(existsSync(join(outDir, "index.html"))).toBe(true);
    expect(existsSync(join(outDir, "en/index.html"))).toBe(true);
    expect(existsSync(join(outDir, "guide/quick-start/index.html"))).toBe(true);
    expect(existsSync(join(outDir, "en/guide/quick-start/index.html"))).toBe(true);
    expect(existsSync(join(outDir, "v0/index.html"))).toBe(true);
    expect(existsSync(join(outDir, "v0/guide/deploy/index.html"))).toBe(true);
    expect(existsSync(join(outDir, "404.html"))).toBe(true);

    const zhHtml = readFileSync(join(outDir, "guide/quick-start/index.html"), "utf8");
    expect(zhHtml).toContain('<pre data-language="mermaid"><code>');
    expect(zhHtml).not.toContain("<svg viewBox");
    expect(zhHtml).toContain('<main class="rin-docs-main">');
    expect(zhHtml).toContain('<div class="rin-docs-content rin-classic-show">');

    const v0Html = readFileSync(join(outDir, "v0/guide/deploy/index.html"), "utf8");
    expect(v0Html).toContain("rin-legacy-banner");
    expect(v0Html).toContain('src="/docs/rin-icon.png"');

    const cssFile = report.styles[0]!;
    expect(cssFile.css).toContain("--rin-bg");
    expect(cssFile.css).toMatch(
      /\.rin-docs-toc\{[^}]*position:\s*sticky;[^}]*top:\s*var\(--rin-header-height\)/,
    );
    expect(cssFile.css).toContain(".rin-code-block");
    expect(cssFile.css).toContain(".rin-mermaid");
    expect(cssFile.css).toMatch(/filter:\s*none\s*!important/);
    expect(cssFile.css).toMatch(/box-shadow:\s*none\s*!important/);
    expect(existsSync(join(outDir, cssFile.path))).toBe(true);

    const clientJsFiles = (await import("node:fs"))
      .readdirSync(join(outDir, "assets"))
      .filter((name) => name.startsWith("docs.") && name.endsWith(".js"));
    expect(clientJsFiles.length).toBe(1);
    const clientJs = readFileSync(join(outDir, "assets", clientJsFiles[0]!), "utf8");
    expect(clientJs).toContain("rin-code-block");
    expect(clientJs).toContain("rin-copy-btn");
    expect(clientJs).toContain("data-language");
    expect(clientJs).toContain('"mermaid"');
    expect(clientJs).toContain("mermaid.esm.min.mjs");
    expect(clientJs).toContain("redux-color");
    expect(clientJs).toContain("redux-dark-color");
    expect(clientJs).toContain("borderColorArray");
    expect(clientJs).toContain("bkgColorArray");
    expect(clientJs).toContain("nodeShadow");
    expect(clientJs).toContain('removeAttribute("filter")');
    expect(() => new Function(clientJs)).not.toThrow();

    const searchFiles = (await import("node:fs"))
      .readdirSync(join(outDir, "assets"))
      .filter((name) => name.startsWith("search.v1.zh."));
    expect(searchFiles.length).toBe(1);
    const searchEntries = JSON.parse(
      readFileSync(join(outDir, "assets", searchFiles[0]!), "utf8"),
    ) as Array<{ title: string; section?: string; excerpt: string }>;
    const installSection = searchEntries.find((e) => e.section === "安装");
    expect(installSection?.excerpt).toContain("运行安装命令即可启动");
  });

  test("supports disabling mermaid or providing custom browser mermaid script/css URLs", async () => {
    const root = mkdtempSync(join(tmpdir(), "rin-ssg-mermaid-"));
    tempDirs.push(root);

    const zhDir = join(root, "content/v1/zh_CN");
    mkdirSync(zhDir, { recursive: true });
    writeFileSync(join(zhDir, "guide.md"), "# Guide\n\n```mermaid\ngraph TD\n  A-->B\n```\n");

    const disabledOut = join(root, "dist-disabled");
    await buildStaticSite(
      createDocsSite({
        title: "Rin",
        outDir: disabledOut,
        defaultVersion: "v1",
        defaultLocale: "zh",
        mermaid: false,
        versions: [
          {
            id: "v1",
            label: "v1",
            rootDir: join(root, "content/v1"),
            locales: [{ id: "zh", label: "中文", dir: "zh_CN" }],
          },
        ],
      }),
    );

    const disabledJsFile = (await import("node:fs"))
      .readdirSync(join(disabledOut, "assets"))
      .find((name) => name.startsWith("docs.") && name.endsWith(".js"))!;
    const disabledJs = readFileSync(join(disabledOut, "assets", disabledJsFile), "utf8");
    expect(disabledJs).not.toContain("mermaid.esm.min.mjs");
    expect(() => new Function(disabledJs)).not.toThrow();

    const customOut = join(root, "dist-custom");
    await buildStaticSite(
      createDocsSite({
        title: "Rin",
        outDir: customOut,
        defaultVersion: "v1",
        defaultLocale: "zh",
        mermaid: {
          scriptUrl: "https://example.com/mermaid.mjs",
          cssUrl: "https://example.com/mermaid.css",
        },
        versions: [
          {
            id: "v1",
            label: "v1",
            rootDir: join(root, "content/v1"),
            locales: [{ id: "zh", label: "中文", dir: "zh_CN" }],
          },
        ],
      }),
    );

    const customJsFile = (await import("node:fs"))
      .readdirSync(join(customOut, "assets"))
      .find((name) => name.startsWith("docs.") && name.endsWith(".js"))!;
    const customJs = readFileSync(join(customOut, "assets", customJsFile), "utf8");
    expect(customJs).toContain("https://example.com/mermaid.mjs");
    expect(customJs).toContain("https://example.com/mermaid.css");
    expect(() => new Function(customJs)).not.toThrow();
  });
});
