import { describe, expect, test } from "bun:test";
import { renderMarkdownEdgeFallback } from "@openrin/markdown/edge";
import { extractPlainText } from "@openrin/markdown/text";
import { wordPressHtmlToMarkdown } from "../lib/wordpress-html.ts";

describe("wordPressHtmlToMarkdown (#793)", () => {
  test("preserves headings, wp:code blocks, literal script mentions, and wraps interactive wp:html in a sandboxed iframe", async () => {
    const wpContent = `<!-- wp:heading {"level":3,"align":"center"} -->
<h3 class="wp-block-heading">WordPress写文章时如何防止对Js脚本进行自动转义</h3>
<!-- /wp:heading -->

<!-- wp:paragraph -->
<p>1. 采用引入外部文件的方式：</p>
<!-- /wp:paragraph -->

<!-- wp:code -->
<pre class="wp-block-code"><code>&lt;script src="xxx.js" type="text/javascript"&gt;&lt;/script&gt;</code></pre>
<!-- /wp:code -->

<!-- wp:paragraph -->
<p>而采用直接带入js的形式&lt;script type="text/javascript"&gt;&lt;!--mce:1--&gt;&lt;/script&gt;会被直接转义。</p>
<!-- /wp:paragraph -->

<!-- wp:code -->
<pre class="wp-block-code"><code class="language-html">&lt;script type="text/javascript"&gt;&lt;!--mce:1--&gt;&lt;/script&gt;</code></pre>
<!-- /wp:code -->

<!-- wp:html -->
<meta charset="utf-8">
<style type="text/css">
  input.cyan { background-color: #34A853; }
</style>
<div class="cyc">
  <textarea class="cyk" id="jscode"></textarea>
  <input class="cyan" onclick="encodeJS();" value="编码" type="button" />
</div>
<script type="text/javascript">
  function D(obj) { return document.getElementById(obj); }
  // 执行
  function encodeJS() {
    var es = escape(D('jscode').value);
    D('jscode').value = "document.write(unescape('" + es + "'));";
  }
</script>
<!-- /wp:html -->`;

    const md = wordPressHtmlToMarkdown(wpContent);

    // Heading and both fenced code blocks are preserved verbatim.
    expect(md).toContain("### WordPress写文章时如何防止对Js脚本进行自动转义");
    expect(md).toContain('```\n<script src="xxx.js" type="text/javascript"></script>\n```');
    expect(md).toContain('```html\n<script type="text/javascript"><!--mce:1--></script>\n```');

    // Literal script mention in prose stays escaped so it renders visibly.
    expect(md).toContain('&lt;script type="text/javascript"&gt;');

    // Interactive wp:html block becomes a single-line sandboxed iframe without allow-same-origin.
    const iframeMatch = md.match(/<iframe\b[^>]*><\/iframe>/);
    expect(iframeMatch).not.toBeNull();
    const iframeTag = iframeMatch![0];
    expect(iframeTag).not.toContain("\n");
    expect(iframeTag).toContain('sandbox="allow-scripts allow-forms allow-popups allow-modals"');
    expect(iframeTag).not.toContain("allow-same-origin");
    expect(iframeTag).toContain("&#10;");
    expect(iframeTag).toContain("encodeJS");

    // Plain-text excerpt excludes raw iframe HTML/JS garbage.
    const plain = extractPlainText(md);
    expect(plain).toContain("WordPress写文章时如何防止对Js脚本进行自动转义");
    expect(plain).not.toContain("function encodeJS");
    expect(plain).not.toContain("allow-scripts");

    // Full Markdown edge render preserves code blocks, prose, and sandboxed iframe.
    const rendered = await renderMarkdownEdgeFallback(md, { allowStyleBlocks: true });
    expect(rendered.renderedHtml).toContain("<h3");
    expect(rendered.renderedHtml).toContain("<pre");
    expect(rendered.renderedHtml).toContain("&lt;script src=");
    expect(rendered.renderedHtml).toContain("<iframe ");
    expect(rendered.renderedHtml).toContain(
      'sandbox="allow-scripts allow-forms allow-popups allow-modals"',
    );
    expect(rendered.renderedHtml).not.toContain("allow-same-origin");
    expect(rendered.renderedHtml).not.toContain("<script>");
  });

  test("strips stray script/style tags outside wp:html blocks", () => {
    const html = "<p>Safe text</p><script>evil()</script><style>body{display:none}</style>";
    const md = wordPressHtmlToMarkdown(html);
    expect(md).toBe("Safe text");
    expect(md).not.toContain("evil");
    expect(md).not.toContain("display:none");
  });

  test("converts classic WordPress HTML elements cleanly", () => {
    const html = `
      <h2>Section Title</h2>
      <p>Hello <strong>world</strong> and <em>friends</em> with <code>&lt;div&gt;</code> and <a href="https://example.com">link</a>.</p>
      <p><img src="https://example.com/pic.png" alt="Demo" /><img src="javascript:alert(1)" alt="Bad" /></p>
      <blockquote><p>Quoted text</p></blockquote>
      <ul><li>One</li><li>Two</li></ul>
      <ol><li>First</li><li>Second</li></ol>
      <table><thead><tr><th>Name</th><th>Val</th></tr></thead><tbody><tr><td>A</td><td>1</td></tr></tbody></table>
    `;
    const md = wordPressHtmlToMarkdown(html);
    expect(md).toContain("## Section Title");
    expect(md).toContain("**world**");
    expect(md).toContain("*friends*");
    expect(md).toContain("`<div>`");
    expect(md).toContain("[link](https://example.com)");
    expect(md).toContain("![Demo](https://example.com/pic.png)");
    expect(md).not.toContain("javascript:alert");
    expect(md).toContain("> Quoted text");
    expect(md).toContain("- One\n- Two");
    expect(md).toContain("1. First\n2. Second");
    expect(md).toContain("| Name | Val |\n| --- | --- |\n| A | 1 |");
  });
});
