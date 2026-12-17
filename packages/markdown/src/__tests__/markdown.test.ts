import { describe, expect, test } from "bun:test";
import { renderMarkdownBrowser, renderMarkdownEdgeSync } from "../browser.ts";
import {
  extractImagesFromMarkdown,
  extractPlainText,
  joinMarkdownBlocks,
  renderMarkdownEdgeFallback,
  sanitizeRenderedHtml,
  splitMarkdownBlocks,
} from "../edge.ts";

describe("@openrin/markdown", () => {
  test("strips dangerous tags, event handlers, and javascript URIs", async () => {
    const dirty = `
      <p onclick="alert(1)">Hello</p>
      <script>alert("xss")</script>
      <iframe src="javascript:alert(1)"></iframe>
      <iframe src="data:text/html,<script>alert(1)</script>"></iframe>
      <iframe src="vbscript:msgbox(1)"></iframe>
      <a href="java&#x09;script:alert(1)">Click</a>
      <a href="https://rin.example" target="_blank">Safe</a>
      <img src="x" onerror="fetch('/steal')" />
      <img src="data:image/svg+xml;base64,PHN2Zz4=" />
      <img src="data:image/png;base64,iVBORw0KGgo=" alt="ok" />
    `;
    const clean = await sanitizeRenderedHtml(dirty);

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

  test("preserves safe SVG geometry while stripping foreignObject and onload", async () => {
    const svg = `
      <svg viewBox="0 0 100 100" onload="alert(1)">
        <foreignObject><body onload="alert(2)">xss</body></foreignObject>
        <path d="M0 0 L10 10" stroke="#111" onclick="evil()"></path>
      </svg>
    `;
    const clean = await sanitizeRenderedHtml(svg);

    expect(clean).toContain("<svg");
    expect(clean).toContain('<path d="M0 0 L10 10" stroke="#111">');
    expect(clean).not.toContain("foreignObject");
    expect(clean).not.toContain("onload");
    expect(clean).not.toContain("onclick");
  });

  test("edge fallback compiles GFM, extracts TOC with deduplicated IDs, and extracts plain text", async () => {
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

    const compiled = await renderMarkdownEdgeFallback(md);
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

  test("transforms GitHub-style callouts and preserves regular blockquotes", async () => {
    const md = [
      "> [!NOTE]",
      "> Helpful **note** with `code`.",
      "",
      "> [!TIP] Pro Tip",
      "> Line one",
      "> Line two",
      "",
      "> [!IMPORTANT]",
      "> Key detail.",
      "",
      "> [!WARNING]",
      "> Be careful.",
      "",
      "> [!CAUTION]",
      "> Danger zone.",
      "",
      "> Just a normal quote.",
    ].join("\n");

    const compiled = await renderMarkdownEdgeFallback(md);
    expect(compiled.renderedHtml).toContain('data-callout="note"');
    expect(compiled.renderedHtml).toContain("<span>Note</span>");
    expect(compiled.renderedHtml).toContain("<strong>note</strong>");
    expect(compiled.renderedHtml).toContain('data-callout="tip"');
    expect(compiled.renderedHtml).toContain("<span>Pro Tip</span>");
    expect(compiled.renderedHtml).toContain('data-callout="important"');
    expect(compiled.renderedHtml).toContain('data-callout="warning"');
    expect(compiled.renderedHtml).toContain('data-callout="caution"');
    expect(compiled.renderedHtml).toContain('viewBox="0 0 24 24"');
    expect(compiled.renderedHtml).toContain('stroke-linecap="round"');
    expect(compiled.renderedHtml).toContain('stroke-linejoin="round"');
    expect(compiled.renderedHtml).toMatch(/<path\b[^>]*\/>/);
    expect(compiled.renderedHtml).not.toMatch(/<path\b[^>]*[^/]><path\b/);
    expect(compiled.renderedHtml).toContain(
      "<blockquote>\n<p>Just a normal quote.</p>\n</blockquote>",
    );
  });

  test("edge fallback highlights code blocks safely across languages", async () => {
    const md = [
      "```ts",
      'const msg = "<script>alert(1)</script>"; // comment',
      "```",
      "",
      "```diff",
      "+added line",
      "-removed line",
      "```",
      "",
      "```json",
      '{"ok": true, "count": 42}',
      "```",
    ].join("\n");

    const compiled = await renderMarkdownEdgeFallback(md);
    expect(compiled.renderedHtml).toContain('class="rin-code" data-language="ts"');
    expect(compiled.renderedHtml).toContain('class="rin-tok-keyword">const</span>');
    expect(compiled.renderedHtml).toContain('class="rin-tok-comment">// comment</span>');
    expect(compiled.renderedHtml).not.toContain("<script>alert(1)</script>");
    expect(compiled.renderedHtml).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(compiled.renderedHtml).toContain('class="rin-tok-added">+added line</span>');
    expect(compiled.renderedHtml).toContain('class="rin-tok-deleted">-removed line</span>');
    expect(compiled.renderedHtml).toContain('class="rin-tok-number">42</span>');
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

  test("allows arbitrary http(s)/relative iframes, supports sandbox-isolated srcdoc, enables breaks, and strips pre code from plainText", async () => {
    const cleanCustom = await sanitizeRenderedHtml(
      '<iframe src="https://demo.custom-site.example/embed?a=1&amp;b=2" allowfullscreen><script>alert(1)</script></iframe>',
    );
    expect(cleanCustom).toContain('<iframe src="https://demo.custom-site.example/embed?a=1&b=2"');
    expect(cleanCustom).toContain('loading="lazy"');
    expect(cleanCustom).toContain('referrerpolicy="strict-origin-when-cross-origin"');
    expect(cleanCustom).not.toContain("<script");
    expect(await sanitizeRenderedHtml(cleanCustom)).toBe(cleanCustom);

    const cleanBili = await sanitizeRenderedHtml(
      '<iframe src="//player.bilibili.com/player.html?bvid=BV1xx&amp;p=1" referrerpolicy="no-referrer" loading="eager" onload="alert(1)"></iframe>',
    );
    expect(cleanBili).toContain('src="https://player.bilibili.com/player.html?bvid=BV1xx&p=1"');
    expect(cleanBili).toContain('referrerpolicy="no-referrer"');
    expect(cleanBili).toContain('loading="eager"');
    expect(cleanBili).not.toContain("onload");

    const cleanRelative = await sanitizeRenderedHtml('<iframe src="/demos/widget.html"></iframe>');
    expect(cleanRelative).toContain('src="/demos/widget.html"');

    const cleanSrcdoc = await sanitizeRenderedHtml(
      '<iframe srcdoc="<p>Hello &amp; Hi</p><script>console.log(1)</script>" onload="alert(1)"></iframe>',
    );
    expect(cleanSrcdoc).toContain(
      'srcdoc="&lt;p&gt;Hello &amp; Hi&lt;/p&gt;&lt;script&gt;console.log(1)&lt;/script&gt;"',
    );
    expect(cleanSrcdoc).toContain('sandbox="allow-scripts"');
    expect(cleanSrcdoc).not.toContain("onload");
    expect(await sanitizeRenderedHtml(cleanSrcdoc)).toBe(cleanSrcdoc);

    const cleanSrcdocSandbox = await sanitizeRenderedHtml(
      '<iframe srcdoc="<p>Form</p>" sandbox="allow-scripts allow-same-origin allow-top-navigation allow-forms"></iframe>',
    );
    expect(cleanSrcdocSandbox).toContain('sandbox="allow-scripts allow-forms"');
    expect(cleanSrcdocSandbox).not.toContain("allow-same-origin");
    expect(cleanSrcdocSandbox).not.toContain("allow-top-navigation");

    const restrictiveSrcdoc = await sanitizeRenderedHtml(
      '<iframe srcdoc="<p>Locked</p>" sandbox=""></iframe>',
    );
    expect(restrictiveSrcdoc).toContain('sandbox=""');
    expect(restrictiveSrcdoc).not.toContain("allow-scripts");

    const sameOriginAttempt = await sanitizeRenderedHtml(
      '<iframe srcdoc="<p>Locked</p>" sandbox="allow-same-origin"></iframe>',
    );
    expect(sameOriginAttempt).toContain('sandbox=""');

    const adjacent = await sanitizeRenderedHtml(
      '<iframe src="https://a.example"></iframe><p>between</p><iframe src="https://b.example"></iframe>',
    );
    expect(adjacent).toContain("<p>between</p>");
    expect(adjacent).toContain('src="https://a.example/"');
    expect(adjacent).toContain('src="https://b.example/"');

    const cleanVideo = await sanitizeRenderedHtml(
      '<video controls src="/blob/demo.mp4" onerror="alert(1)"><source src="/blob/demo.mp4" type="video/mp4" /></video>',
    );
    expect(cleanVideo).toContain("<video controls");
    expect(cleanVideo).toContain('<source src="/blob/demo.mp4" type="video/mp4" />');
    expect(cleanVideo).not.toContain("onerror");

    const compiled = await renderMarkdownEdgeFallback(
      "Line one\nLine two\n\n```ts\nconst secret = 1;\n```",
    );
    expect(compiled.renderedHtml).toContain("Line one<br>Line two");
    expect(compiled.plainText).toBe("Line one Line two");
  });

  test("highlights env, powershell, and markdown fenced blocks", async () => {
    const envHtml = (await renderMarkdownEdgeFallback("```env\nAPI_KEY=secret\n```")).renderedHtml;
    expect(envHtml).toContain('data-language="env"');
    expect(envHtml).toContain("rin-tok-attr");

    const psHtml = (await renderMarkdownEdgeFallback("```powershell\n# comment\necho $HOME\n```"))
      .renderedHtml;
    expect(psHtml).toContain('data-language="powershell"');
    expect(psHtml).toContain("rin-tok-comment");
    expect(psHtml).toContain("rin-tok-type");

    const mdHtml = (
      await renderMarkdownEdgeFallback("```markdown\n# Title\n`code` [link](https://rin.org)\n```")
    ).renderedHtml;
    expect(mdHtml).toContain('data-language="markdown"');
    expect(mdHtml).toContain("rin-tok-keyword");
    expect(mdHtml).toContain("rin-tok-string");
    expect(mdHtml).toContain("rin-tok-fn");
  });

  test("HTMLRewriter sanitizer handles edge cases, Shiki styles, and large HTML fast", async () => {
    const edgeHtml = [
      "<!-- hidden comment --><SCRIPT>evil()</SCRIPT><style>body{display:none}</style>",
      '<p title="a > b" data-x="1">a < b and <span style="--shiki-light:#24292E;--shiki-dark:#E1E4E8">tok</span></p>',
      "<textarea>dropped</textarea><script>also-kept",
    ].join("");
    const clean = await sanitizeRenderedHtml(edgeHtml);
    expect(clean).not.toContain("hidden comment");
    expect(clean).not.toContain("evil()");
    expect(clean).not.toContain("display:none");
    expect(clean).not.toContain("dropped");
    expect(clean).not.toContain("<script");
    expect(clean).not.toContain("also-kept");
    expect(clean).toContain('title="a > b"');
    expect(clean).toContain('data-x="1"');
    expect(clean).toContain('style="--shiki-light: #24292E; --shiki-dark: #E1E4E8"');

    const shikiLine =
      '<span class="line"><span style="color:#D73A49;--shiki-dark:#F97583">const</span><span style="color:#24292E;--shiki-dark:#E1E4E8"> x = 1;</span></span>\n';
    const bigHtml = `<pre class="shiki"><code>${shikiLine.repeat(1200)}</code></pre>`;
    const t0 = performance.now();
    const out = await sanitizeRenderedHtml(bigHtml);
    const elapsedMs = performance.now() - t0;
    expect(out).toContain("--shiki-dark: #F97583");
    expect(elapsedMs).toBeLessThan(20);
  });

  test("edge fallback and sync preview preserve inline and display math while ignoring $ inside code", async () => {
    const md = [
      "Inline `$HOME` stays code, while $a_1 + b_2 < c$ is preserved.",
      "",
      "$$",
      "\\int_0^1 x^2 dx",
      "$$",
      "",
      "```ts",
      "const cost = '$100 + $200';",
      "```",
    ].join("\n");

    const edge = await renderMarkdownEdgeFallback(md);
    expect(edge.features.hasMath).toBe(true);
    expect(edge.renderedHtml).toContain("<code>$HOME</code>");
    expect(edge.renderedHtml).toContain(
      '<span class="rin-math-inline" data-rin-math="inline">a_1 + b_2 &lt; c</span>',
    );
    expect(edge.renderedHtml).toContain(
      '<div class="rin-math-block" data-rin-math="block">\\int_0^1 x^2 dx</div>',
    );
    expect(edge.renderedHtml).not.toContain("<em>");

    const sync = renderMarkdownEdgeSync(md);
    expect(sync.features.hasMath).toBe(true);
    expect(sync.renderedHtml).toContain(
      '<span class="rin-math-inline" data-rin-math="inline">a_1 + b_2 &lt; c</span>',
    );
    expect(sync.renderedHtml).toContain(
      '<div class="rin-math-block" data-rin-math="block">\\int_0^1 x^2 dx</div>',
    );

    const codeOnly = await renderMarkdownEdgeFallback("Price is `$50` and ```sh\necho $HOME\n```");
    expect(codeOnly.features.hasMath).toBe(false);
  });
});
