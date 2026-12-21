import { describe, expect, test } from "bun:test";
import { registerBlogPermissions } from "@openrin/blog-core/rbac";
import { Router } from "@openrin/contracts/router";
import type { ServerEnv } from "@openrin/server";
import { D1_SKIP_BOOKMARK_HEADER, getCacheScope } from "@openrin/server/cache-scope";
import { AppError } from "@openrin/server/errors";
import {
  extractPreviewSegments,
  registerEntryEmbedPreviewRoute,
} from "../server/entries-embed-preview.ts";

describe("entries embed preview route", () => {
  test("extractPreviewSegments parses sentinel blocks and maps unresolved placeholders to null", () => {
    const nonce = "abc123def456";
    const resolved =
      `<!--rin-ep:${nonce}:0--><div class="rin-download-card">Kit</div><!--/rin-ep:${nonce}:0-->` +
      `<!--rin-ep:${nonce}:1--><div class="rin-embed" data-rin-embed="poll" data-rin-embed-key="missing"></div><!--/rin-ep:${nonce}:1-->` +
      `<!--rin-ep:${nonce}:2-->   <!--/rin-ep:${nonce}:2-->`;

    const items = extractPreviewSegments(
      resolved,
      [
        { type: "download", key: "kit" },
        { type: "poll", key: "missing" },
        { type: "poll", key: "empty" },
      ],
      nonce,
    );

    expect(items).toEqual({
      "download:kit": '<div class="rin-download-card">Kit</div>',
      "poll:missing": null,
      "poll:empty": null,
    });
  });

  test("POST /embeds/preview batches unique refs once, sets no-store/none scope, and enforces permissions", async () => {
    registerBlogPermissions();
    let resolverCalls = 0;
    let lastHtml = "";
    let lastLocale = "";

    const app = new Router<ServerEnv>();
    app.onError((err, c) => {
      if (err instanceof AppError) {
        return c.json({ error: { code: err.code, message: err.message } }, err.status as never);
      }
      return c.json({ error: String(err) }, 500);
    });
    let currentRole = "author";

    app.use("*", async (c, next) => {
      c.set("user", {
        id: 1,
        username: "editor",
        role: currentRole,
      } as never);
      c.set("rawDb", {} as never);
      c.set("pluginHost", {
        kernel: {
          service(name: string) {
            if (name === "proseEmbedResolver") {
              return async (input: { html: string; locale: string }) => {
                resolverCalls += 1;
                lastHtml = input.html;
                lastLocale = input.locale;
                return input.html.replace(
                  '<div class="rin-embed" data-rin-embed="download" data-rin-embed-key="kit"></div>',
                  '<div class="rin-entry-downloads">Card Kit</div>',
                );
              };
            }
            if (name === "proseEmbedAssetUrls") {
              return async () => ["/assets/plugin-downloads.css", "/assets/plugin-polls.css"];
            }
            return undefined;
          },
        },
      } as never);
      await next();
    });
    registerEntryEmbedPreviewRoute(app);

    const res = await app.fetch(
      new Request("https://example.com/embeds/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          locale: "en",
          entrySlug: "hello-world",
          embeds: [
            { type: "download", key: "kit" },
            { type: "download", key: "kit" },
            { type: "poll", key: "missing-poll" },
          ],
        }),
      }),
      {} as never,
      undefined,
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(getCacheScope(res.headers)).toBe("none");
    expect(res.headers.get(D1_SKIP_BOOKMARK_HEADER)).toBe("1");
    expect(resolverCalls).toBe(1);
    expect(lastLocale).toBe("en");
    expect(lastHtml.match(/data-rin-embed="download"/g)?.length).toBe(1);

    const body = (await res.json()) as {
      items: Record<string, string | null>;
      stylesheets: string[];
    };
    expect(body.items).toEqual({
      "download:kit": '<div class="rin-entry-downloads">Card Kit</div>',
      "poll:missing-poll": null,
    });
    expect(body.stylesheets).toEqual(["/assets/plugin-downloads.css", "/assets/plugin-polls.css"]);

    // Rejects invalid embed key format
    const badRes = await app.fetch(
      new Request("https://example.com/embeds/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ embeds: [{ type: "download", key: "../bad!" }] }),
      }),
      {} as never,
      undefined,
    );
    expect(badRes.status).toBe(400);

    // Rejects users without entry editing permissions
    currentRole = "member";
    const forbiddenRes = await app.fetch(
      new Request("https://example.com/embeds/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ embeds: [{ type: "download", key: "kit" }] }),
      }),
      {} as never,
      undefined,
    );
    expect(forbiddenRes.status).toBe(403);
  });
});
