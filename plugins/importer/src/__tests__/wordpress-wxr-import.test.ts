import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { RinDatabase } from "@openrin/db";
import { renderMarkdownEdgeFallback } from "@openrin/markdown/edge";
import { extractPlainText } from "@openrin/markdown/text";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import { importWordPressXml } from "../lib/importer-entries.ts";
import { extractWxrComments } from "../lib/importer-parsers.ts";
import { wordPressCommentToPlainText, wordPressHtmlToMarkdown } from "../lib/wordpress-html.ts";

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

function setupWxrImportDb() {
  const sqlite = new Database(":memory:");
  for (const file of [
    "../../../../migrations/0000_init.sql",
    "../../../../migrations/0001_moment_translations.sql",
    "../../../../migrations/0002_entry_translation_order.sql",
  ]) {
    sqlite.exec(readFileSync(resolve(import.meta.dir, file), "utf8"));
  }
  const now = new Date().toISOString();
  sqlite
    .prepare(
      "INSERT INTO users (id, username, display_name, password_hash, role, status, created_at, updated_at) VALUES (1, 'admin', 'Admin', 'hash', 'admin', 'active', ?, ?)",
    )
    .run(now, now);
  sqlite
    .prepare(
      "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES ('cache.epoch', '1', 0, ?)",
    )
    .run(now);
  const d1 = createSqliteD1Mock(sqlite) as unknown as D1Database & RinDatabase;
  const queued: unknown[] = [];
  const env = {
    DB: d1,
    TASK_QUEUE: {
      send: async (m: unknown) => {
        queued.push(m);
      },
      sendBatch: async (batch: Array<{ body: unknown }>) => {
        for (const item of batch) queued.push(item.body);
      },
    },
  } as never;
  const readEpoch = () => {
    const row = sqlite
      .prepare("SELECT value_json FROM site_settings WHERE key = 'cache.epoch'")
      .get() as { value_json: string } | null;
    return Number(row?.value_json ?? 0);
  };
  return { sqlite, d1, env, readEpoch };
}

describe("WordPress WXR comment import (#870)", () => {
  test("wordPressCommentToPlainText preserves paragraphs, links, math comparisons, and strips scripts", () => {
    const html = `<p>Hello <a href="https://example.com">world</a> and <a href="javascript:alert(1)">click</a></p>
<p>Check <code>1 &lt; 2</code> or a < b<br />Line two</p><script>evil()</script>`;
    const text = wordPressCommentToPlainText(html);
    expect(text).toBe(
      "Hello world (https://example.com) and click\n\nCheck 1 < 2 or a < b\nLine two",
    );
    expect(text).not.toContain("javascript:");
    expect(text).not.toContain("evil()");
  });

  test("extractWxrComments ignores body-embedded wp:comment snippets and filters pingbacks/trashed comments", () => {
    const itemBlock = `
      <title>Meta Post</title>
      <content:encoded><![CDATA[<pre>&lt;wp:comment&gt;<wp:comment><wp:comment_content>Fake inside body</wp:comment_content></wp:comment></pre>]]></content:encoded>
      <wp:comment>
        <wp:comment_id>10</wp:comment_id>
        <wp:comment_author><![CDATA[Alice]]]]><![CDATA[>Smith]]></wp:comment_author>
        <wp:comment_author_email>alice@example.com</wp:comment_author_email>
        <wp:comment_author_url>https://alice.example</wp:comment_author_url>
        <wp:comment_date_gmt>0000-00-00 00:00:00</wp:comment_date_gmt>
        <wp:comment_date>2025-02-01 10:00:00</wp:comment_date>
        <wp:comment_content><![CDATA[<p>Real comment</p>]]></wp:comment_content>
        <wp:comment_approved>1</wp:comment_approved>
        <wp:comment_type>comment</wp:comment_type>
        <wp:comment_parent>0</wp:comment_parent>
      </wp:comment>
      <wp:comment>
        <wp:comment_id>11</wp:comment_id>
        <wp:comment_content><![CDATA[Pingback]]></wp:comment_content>
        <wp:comment_approved>1</wp:comment_approved>
        <wp:comment_type>pingback</wp:comment_type>
      </wp:comment>
      <wp:comment>
        <wp:comment_id>12</wp:comment_id>
        <wp:comment_content><![CDATA[Trashed]]></wp:comment_content>
        <wp:comment_approved>trash</wp:comment_approved>
        <wp:comment_type>comment</wp:comment_type>
      </wp:comment>
    `;
    const extracted = extractWxrComments(itemBlock, "meta-post");
    expect(extracted.skipped).toBe(2);
    expect(extracted.comments).toHaveLength(1);
    expect(extracted.comments[0]).toMatchObject({
      id: 10,
      entrySlug: "meta-post",
      guestName: "Alice]]>Smith",
      guestEmail: "alice@example.com",
      guestWebsite: "https://alice.example",
      content: "Real comment",
      status: "approved",
      createdAt: "2025-02-01T10:00:00.000Z",
    });
  });

  test("imports threaded WordPress comments, sanitizes URLs, deduplicates re-imports, and attaches new comments to existing posts", async () => {
    const { sqlite, d1, env, readEpoch } = setupWxrImportDb();
    let publicChanges = 0;

    const initialWxr = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:wp="http://wordpress.org/export/1.2/" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:excerpt="http://wordpress.org/export/1.2/excerpt/">
  <channel>
    <item>
      <title>First Post</title>
      <wp:post_type>post</wp:post_type>
      <wp:post_name>first-post</wp:post_name>
      <wp:status>publish</wp:status>
      <wp:post_date_gmt>2025-01-01 00:00:00</wp:post_date_gmt>
      <content:encoded><![CDATA[<p>Hello</p>]]></content:encoded>
      <wp:comment>
        <wp:comment_id>102</wp:comment_id>
        <wp:comment_author>Bob</wp:comment_author>
        <wp:comment_author_email>bob@example.com</wp:comment_author_email>
        <wp:comment_author_url>javascript:alert(1)</wp:comment_author_url>
        <wp:comment_date_gmt>2025-01-02 01:00:00</wp:comment_date_gmt>
        <wp:comment_content><![CDATA[<p>Reply to Alice</p>]]></wp:comment_content>
        <wp:comment_approved>0</wp:comment_approved>
        <wp:comment_type></wp:comment_type>
        <wp:comment_parent>101</wp:comment_parent>
      </wp:comment>
      <wp:comment>
        <wp:comment_id>101</wp:comment_id>
        <wp:comment_author>Alice</wp:comment_author>
        <wp:comment_author_email>alice@example.com</wp:comment_author_email>
        <wp:comment_author_url>https://alice.example/blog</wp:comment_author_url>
        <wp:comment_date_gmt>2025-01-02 00:00:00</wp:comment_date_gmt>
        <wp:comment_content><![CDATA[<p>Root comment</p>]]></wp:comment_content>
        <wp:comment_approved>1</wp:comment_approved>
        <wp:comment_type>comment</wp:comment_type>
        <wp:comment_parent>0</wp:comment_parent>
      </wp:comment>
      <wp:comment>
        <wp:comment_id>103</wp:comment_id>
        <wp:comment_author>Spammer</wp:comment_author>
        <wp:comment_date_gmt>2025-01-02 02:00:00</wp:comment_date_gmt>
        <wp:comment_content><![CDATA[Buy cheap stuff]]></wp:comment_content>
        <wp:comment_approved>spam</wp:comment_approved>
        <wp:comment_type>comment</wp:comment_type>
        <wp:comment_parent>0</wp:comment_parent>
      </wp:comment>
    </item>
  </channel>
</rss>`;

    const first = await importWordPressXml({
      db: d1,
      d1,
      env,
      authorId: 1,
      input: { xml: initialWxr },
      onPublicChange: () => {
        publicChanges += 1;
      },
    });
    expect(first.importedEntries).toBe(1);
    expect(first.importedComments).toBe(3);
    expect(first.skipped).toBe(0);
    expect(readEpoch()).toBe(2);
    expect(publicChanges).toBe(1);

    const rows = sqlite
      .prepare(
        "SELECT id, entry_id, parent_id, guest_name, guest_email, guest_website, content, status FROM comments ORDER BY id ASC",
      )
      .all() as Array<{
      id: number;
      entry_id: number;
      parent_id: number | null;
      guest_name: string;
      guest_email: string;
      guest_website: string;
      content: string;
      status: string;
    }>;
    expect(rows).toHaveLength(3);
    const alice = rows.find((r) => r.guest_name === "Alice")!;
    const bob = rows.find((r) => r.guest_name === "Bob")!;
    const spammer = rows.find((r) => r.guest_name === "Spammer")!;
    expect(alice.status).toBe("approved");
    expect(alice.parent_id).toBeNull();
    expect(alice.guest_website).toBe("https://alice.example/blog");
    expect(alice.content).toBe("Root comment");
    expect(bob.status).toBe("pending");
    expect(bob.parent_id).toBe(alice.id);
    expect(bob.guest_website).toBe("");
    expect(bob.content).toBe("Reply to Alice");
    expect(spammer.status).toBe("rejected");

    // Re-importing with one additional approved reply attaches only the new comment to the existing entry.
    const followUpWxr = initialWxr.replace(
      "</item>",
      `  <wp:comment>
        <wp:comment_id>104</wp:comment_id>
        <wp:comment_author>Carol</wp:comment_author>
        <wp:comment_date_gmt>2025-01-03 00:00:00</wp:comment_date_gmt>
        <wp:comment_content><![CDATA[Follow-up reply]]></wp:comment_content>
        <wp:comment_approved>1</wp:comment_approved>
        <wp:comment_type>comment</wp:comment_type>
        <wp:comment_parent>101</wp:comment_parent>
      </wp:comment>
    </item>`,
    );

    const second = await importWordPressXml({
      db: d1,
      d1,
      env,
      authorId: 1,
      input: { xml: followUpWxr },
      onPublicChange: () => {
        publicChanges += 1;
      },
    });
    expect(second.importedEntries).toBe(0);
    expect(second.importedComments).toBe(1);
    expect(second.skipped).toBe(4); // 1 existing entry + 3 existing comments
    expect(readEpoch()).toBe(3);
    expect(publicChanges).toBe(2);

    const carol = sqlite
      .prepare("SELECT parent_id, content, status FROM comments WHERE guest_name = 'Carol'")
      .get() as { parent_id: number | null; content: string; status: string } | null;
    expect(carol).toEqual({
      parent_id: alice.id,
      content: "Follow-up reply",
      status: "approved",
    });
  });

  test("handles absent comments table gracefully without failing entry import", async () => {
    const { sqlite, d1, env, readEpoch } = setupWxrImportDb();
    sqlite.exec("DROP TABLE comments;");

    const wxr = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:wp="http://wordpress.org/export/1.2/" xmlns:content="http://purl.org/rss/1.0/modules/content/">
  <channel>
    <item>
      <title>No Comments Table</title>
      <wp:post_type>post</wp:post_type>
      <wp:post_name>no-comments-table</wp:post_name>
      <wp:status>publish</wp:status>
      <content:encoded><![CDATA[<p>Body</p>]]></content:encoded>
      <wp:comment>
        <wp:comment_id>1</wp:comment_id>
        <wp:comment_author>Guest</wp:comment_author>
        <wp:comment_content><![CDATA[Hello]]></wp:comment_content>
        <wp:comment_approved>1</wp:comment_approved>
      </wp:comment>
    </item>
  </channel>
</rss>`;

    const stats = await importWordPressXml({
      db: d1,
      d1,
      env,
      authorId: 1,
      input: { xml: wxr },
    });
    expect(stats.importedEntries).toBe(1);
    expect(stats.importedComments).toBe(0);
    expect(readEpoch()).toBe(2);
  });
});
