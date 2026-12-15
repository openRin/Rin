/// <reference types="bun" />
import { describe, expect, test } from "bun:test";
import { loadTranslator } from "@rin/i18n/async";
import { renderHtmlDocument } from "@rin/theme-sdk";
import { buildAssetNodes, type WebAssetManifest } from "../../lib/asset-manifest.ts";
import type { PublicComment } from "../components/CommentThread.tsx";
import { StaticComments } from "../components/StaticComments.tsx";
import { createIslandTracker } from "../island.tsx";

const manifest: WebAssetManifest = {
  mode: "prod",
  baseCss: "/base.css",
  themeCss: { classic: "/classic.css", shiue: "/shiue.css" },
  islandsEntry: "/islands.js",
  enhancerEntry: "/enhancer.js",
  islandPreloads: {
    Search: ["/search.js", "/vue.js"],
    Comments: ["/comments.js", "/vue.js"],
    FriendApply: ["/apply.js"],
  },
};

describe("buildAssetNodes", () => {
  test("static production pages have no module scripts or preloads", async () => {
    const { headAssets, bodyEndAssets } = buildAssetNodes(manifest, "classic", new Set(), false);
    expect(bodyEndAssets).toBeNull();
    const html = await renderHtmlDocument([headAssets, bodyEndAssets]);
    expect(html).not.toContain("<script");
    expect(html).not.toContain("modulepreload");
  });

  test("enhancing prose or recording visits needs only the enhancer", async () => {
    const { headAssets, bodyEndAssets } = buildAssetNodes(manifest, "classic", new Set(), true);
    const html = await renderHtmlDocument([headAssets, bodyEndAssets]);
    expect(html).toContain('<script type="module" src="/enhancer.js"></script>');
    expect(html).not.toContain("/islands.js");
    expect(html).not.toContain("modulepreload");
  });

  test("search preloads only its own dependencies and boots islands", async () => {
    const { headAssets, bodyEndAssets } = buildAssetNodes(
      manifest,
      "shiue",
      new Set(["Search"]),
      false,
    );
    const head = await renderHtmlDocument(headAssets);
    expect(head).toContain('rel="modulepreload" href="/search.js"');
    expect(head).toContain('rel="modulepreload" href="/vue.js"');
    expect(head).not.toContain("/comments.js");
    expect(head).not.toContain("/apply.js");
    const body = await renderHtmlDocument(bodyEndAssets);
    expect(body).toContain('<script type="module" src="/islands.js"></script>');
    expect(body).not.toContain("/enhancer.js");
  });

  test("multiple islands share preloads and boot after the enhancer", async () => {
    const { headAssets, bodyEndAssets } = buildAssetNodes(
      manifest,
      "classic",
      new Set(["Search", "Comments"]),
      true,
    );
    const head = await renderHtmlDocument(headAssets);
    expect(head.match(/href="\/vue.js"/g)).toHaveLength(1);
    const body = await renderHtmlDocument(bodyEndAssets);
    expect(body).toMatch(/enhancer\.js.*islands\.js/);
  });

  test("only the active theme stylesheet accompanies the base stylesheet", async () => {
    for (const theme of ["classic", "shiue"]) {
      const { headAssets } = buildAssetNodes(manifest, theme, new Set(), false);
      const html = await renderHtmlDocument(headAssets);
      expect(html).toContain('rel="stylesheet" href="/base.css"');
      expect(html).toContain(`rel="stylesheet" href="/${theme}.css"`);
      expect(html.match(/rel="stylesheet"/g)).toHaveLength(2);
    }
  });

  test("Vite's client is included in development", async () => {
    const { headAssets } = buildAssetNodes(
      { ...manifest, mode: "dev" },
      "classic",
      new Set(),
      false,
    );
    expect(await renderHtmlDocument(headAssets)).toContain("http://localhost:5173/@vite/client");
  });
});

test("island props stay inside their attribute and round trip through JSON", async () => {
  const { renderIsland, used } = createIslandTracker();
  const props = { initialQuery: '"></script><script>alert("x")</script>&' };
  const html = await renderHtmlDocument(
    renderIsland({ name: "Search", props, fallback: "Loading" }),
  );
  expect(used).toEqual(new Set(["Search"]));
  expect(html).toContain('data-hydrate="load"');
  expect(html).toContain(">Loading</div>");
  expect(html).not.toContain("</script>");
  expect(html).toContain("\\u003c/script\\u003e");
  const attribute = html.match(/data-props="([^"]*)"/)?.[1];
  expect(JSON.parse(attribute?.replaceAll("&quot;", '"') ?? "null")).toEqual(props);
});

function comment(id: number, parentId: number | null): PublicComment {
  return {
    id,
    parentId,
    entryId: 42,
    authorName: "Reader",
    authorAvatar: null,
    authorWebsite: null,
    isRegisteredUser: false,
    content: `<reply ${id}>`,
    status: "approved",
    createdAt: "2026-01-01T12:00:00Z",
  };
}

test("StaticComments nests replies, stops cyclic ancestry and registers the visible form", async () => {
  const { used, renderIsland } = createIslandTracker();
  const node = StaticComments({
    entryId: 42,
    locale: "en",
    t: await loadTranslator("en"),
    renderIsland,
    comments: [comment(1, null), comment(2, 1), comment(1, 2), comment(3, 99), comment(4, 4)],
  });
  expect(used.has("Comments")).toBe(true);
  const html = await renderHtmlDocument(node);
  expect(html).toContain('data-rin-island="Comments" data-hydrate="visible"');
  expect(html).toMatch(/id="comment-1".*?<ol .*?id="comment-2".*?<\/ol>.*?id="comment-3"/s);
  expect(html.match(/id="comment-1"/g)).toHaveLength(1);
  expect(html).not.toContain('id="comment-4"');
  expect(html).toContain("&lt;reply 2&gt;");
});

test("StaticComments sanitizes optional rendered HTML", async () => {
  const html = await renderHtmlDocument(
    StaticComments({
      entryId: 42,
      locale: "en",
      t: await loadTranslator("en"),
      renderIsland: createIslandTracker().renderIsland,
      comments: [
        { ...comment(1, null), renderedHtml: "<strong>Hello</strong><script>bad()</script>" },
      ],
    }),
  );
  expect(html).toContain("<strong>Hello</strong>");
  expect(html).not.toContain("<script>");
});
