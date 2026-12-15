import { describe, expect, test } from "bun:test";
import { renderMarkdownBrowser } from "../browser.ts";
import {
  extractImagesFromMarkdown,
  extractPlainText,
  joinMarkdownBlocks,
  renderMarkdownEdgeFallback,
  sanitizeRenderedHtml,
  splitMarkdownBlocks,
} from "../edge.ts";

describe("@openrin/markdown", () => {
  test("strips dangerous tags, event handlers, and javascript URIs", () => {
    const dirty = `
      <p onclick="alert(1)">Hello</p>
      <script>alert("xss")</script>
      <iframe src="https://evil.com"></iframe>
      <a href="java&#x09;script:alert(1)">Click</a>
      <a href="https://rin.example" target="_blank">Safe</a>
      <img src="x" onerror="fetch('/steal')" />
      <img src="data:image/svg+xml;base64,PHN2Zz4=" />
      <img src="data:image/png;base64,iVBORw0KGgo=" alt="ok" />
    `;
    const clean = sanitizeRenderedHtml(dirty);

    expect(clean).not.toContain("<script");
    expect(clean).not.toContain("<iframe");
    expect(clean).not.toContain("onclick");
    expect(clean).not.toContain("onerror");
    expect(clean).not.toContain("javascript:");
    expect(clean).not.toContain("image/svg+xml");
    expect(clean).toContain(
      '<a href="https://rin.example" target="_blank" rel="noopener noreferrer">Safe</a>',
    );
    expect(clean).toContain('src="data:image/png;base64,iVBORw0KGgo="');
  });

  test("preserves safe SVG geometry while stripping foreignObject and onload", () => {
    const svg = `
      <svg viewBox="0 0 100 100" onload="alert(1)">
        <foreignObject><body onload="alert(2)">xss</body></foreignObject>
        <path d="M0 0 L10 10" stroke="#111" onclick="evil()"></path>
      </svg>
    `;
    const clean = sanitizeRenderedHtml(svg);

    expect(clean).toContain("<svg");
    expect(clean).toContain('<path d="M0 0 L10 10" stroke="#111">');
    expect(clean).not.toContain("foreignObject");
    expect(clean).not.toContain("onload");
    expect(clean).not.toContain("onclick");
  });

  test("edge fallback compiles GFM, extracts TOC with deduplicated IDs, and extracts plain text", () => {
    const md = [
      "# Intro",
      "",
      "Hello **world** with `code`.",
      "",
      "## Section",
      "",
      "## Section",
      "",
      "| A | B |",
      "| - | - |",
      "| 1 | 2 |",
    ].join("\n");

    const compiled = renderMarkdownEdgeFallback(md);
    expect(compiled.renderMode).toBe("edge-fallback");
    expect(compiled.toc).toEqual([
      { id: "intro", text: "Intro", depth: 1 },
      { id: "section", text: "Section", depth: 2 },
      { id: "section-2", text: "Section", depth: 2 },
    ]);
    expect(compiled.renderedHtml).toContain('<h2 id="section-2">Section</h2>');
    expect(compiled.renderedHtml).toContain("<table>");
    expect(compiled.plainText).toContain("Hello world with code.");
    expect(extractPlainText("<p>Hi &amp; Bye</p>")).toBe("Hi & Bye");
  });

  test("browser pipeline executes mermaid, highlightCode, and math hooks while ignoring $ inside code", async () => {
    const md = [
      "Inline `$HOME` stays literal, while $E = mc^2$ renders.",
      "",
      "```ts",
      "const price = '$100';",
      "```",
      "",
      "```mermaid",
      "graph TD;",
      "A-->B;",
      "```",
    ].join("\n");

    const result = await renderMarkdownBrowser(md, {
      renderMath: (expr, display) => `<span class="katex" data-display="${display}">${expr}</span>`,
      highlightCode: (code, lang) =>
        `<pre class="shiki" data-language="${lang}" style="--shiki-light:#24292e;--shiki-dark:#e1e4e8"><code>${code}</code></pre>`,
      renderMermaid: () => '<svg viewBox="0 0 10 10"><rect width="10" height="10" /></svg>',
    });

    expect(result.renderMode).toBe("browser-full");
    expect(result.features.hasMermaid).toBe(true);
    expect(result.features.hasMath).toBe(true);
    expect(result.features.hasCode).toBe(true);
    expect(result.renderedHtml).toContain("<code>$HOME</code>");
    expect(result.renderedHtml).toContain(
      '<span class="katex" data-display="false">E = mc^2</span>',
    );
    expect(result.renderedHtml).toContain("--shiki-dark: #e1e4e8");
    expect(result.renderedHtml).toContain("<svg");
  });

  test("splitMarkdownBlocks preserves fenced code and display math blocks, and extractImagesFromMarkdown deduplicates", () => {
    const md = [
      "# Title",
      "",
      "```ts",
      "const a = 1;",
      "",
      "const b = 2;",
      "```",
      "",
      "$$",
      "x = 1",
      "",
      "y = 2",
      "$$",
      "",
      '![one](/blob/a.png) and ![dup](/blob/a.png) and ![two](<https://cdn.example/b.webp> "pic")',
      '<img src="https://cdn.example/c.jpg" alt="c" />',
    ].join("\n");

    const blocks = splitMarkdownBlocks(md);
    expect(blocks).toHaveLength(4);
    expect(blocks[1]).toContain("const a = 1;\n\nconst b = 2;");
    expect(blocks[2]).toContain("x = 1\n\ny = 2");
    expect(joinMarkdownBlocks(blocks)).toContain("# Title\n\n```ts");

    expect(extractImagesFromMarkdown(md)).toEqual([
      "/blob/a.png",
      "https://cdn.example/b.webp",
      "https://cdn.example/c.jpg",
    ]);
  });
});
