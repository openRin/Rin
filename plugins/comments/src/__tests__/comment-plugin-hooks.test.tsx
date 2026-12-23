/** @jsxImportSource @openrin/jsx */
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import "@openrin/blog-core/events";
import {
  appendCommentMeta,
  appendCommentMetaExtras,
  resolveCommentMetaItems,
} from "@openrin/blog-core";
import type { CommentDTO } from "@openrin/blog-core/contracts";
import { registerBlogPermissions } from "@openrin/blog-core/rbac";
import { Router } from "@openrin/contracts/router";
import type { TranslateFn } from "@openrin/i18n/async";
import { renderNode } from "@openrin/jsx";
import { createKernel } from "@openrin/plugin-kernel";
import type { ServerEnv } from "@openrin/server";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import { appendCommentToThread } from "../island/island-dom.ts";
import { createAdminCommentsRoutes } from "../server/routes-admin.ts";
import { createPublicCommentsRoutes } from "../server/routes-public.ts";
import { StaticComments } from "../ssr/StaticComments.tsx";

registerBlogPermissions();

const fakeT: TranslateFn = (key) => key;

function setupDbAndHost() {
  const sqlite = new Database(":memory:");
  sqlite.exec(
    readFileSync(resolve(import.meta.dir, "../../../../migrations/0000_init.sql"), "utf8"),
  );
  sqlite.exec(
    readFileSync(
      resolve(import.meta.dir, "../../../../migrations/0002_entry_translation_order.sql"),
      "utf8",
    ),
  );
  const now = "2026-12-23T00:00:00.000Z";
  sqlite
    .prepare(
      "INSERT INTO users (id, username, display_name, password_hash, role, status, created_at, updated_at) VALUES (1, 'admin', 'Admin', 'hash', 'admin', 'active', ?, ?)",
    )
    .run(now, now);
  sqlite
    .prepare(
      "INSERT INTO entries (id, slug, type, status, listed, author_id, created_at, updated_at) VALUES (1, 'hello', 'post', 'published', 1, 1, ?, ?)",
    )
    .run(now, now);
  sqlite
    .prepare(
      "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, sort_order, updated_at) VALUES (1, 'en', 'Hello', '', 'Hi', '<p>Hi</p>', 0, ?)",
    )
    .run(now);
  sqlite
    .prepare(
      "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES ('cache.epoch', '1', 1, ?), ('comments.config', '{\"requireApproval\":false,\"cooldownSeconds\":0}', 0, ?)",
    )
    .run(now, now);

  const d1 = createSqliteD1Mock(sqlite);
  const host = { kernel: createKernel() };
  const execCtx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;

  const publicApp = new Router<ServerEnv>();
  publicApp.use("*", async (c, next) => {
    c.set("rawDb", d1);
    c.set("db", d1 as never);
    c.set("pluginHost", host as never);
    await next();
  });
  publicApp.route("/", createPublicCommentsRoutes());

  const adminApp = new Router<ServerEnv>();
  adminApp.use("*", async (c, next) => {
    c.set("rawDb", d1);
    c.set("db", d1 as never);
    c.set("pluginHost", host as never);
    c.set("user", {
      id: 1,
      username: "admin",
      displayName: "Admin",
      email: "admin@example.com",
      avatarUrl: null,
      role: "admin",
      status: "active",
    } as never);
    await next();
  });
  adminApp.route("/", createAdminCommentsRoutes());

  return { sqlite, d1, host, publicApp, adminApp, execCtx };
}

describe("comments plugin extension hooks", () => {
  test("public create passes sanitized request context and returns sanitized meta", async () => {
    const { d1, host, publicApp, execCtx } = setupDbAndHost();
    const seen: {
      beforeUa?: string;
      beforeCookie?: string;
      beforeAuth?: string;
      afterUa?: string;
      afterCountry?: string;
      afterSource?: string;
    } = {};

    host.kernel.events.on("comment:before-create", (payload) => {
      seen.beforeUa = payload.request?.header("user-agent");
      seen.beforeCookie = payload.request?.header("cookie");
      seen.beforeAuth = payload.request?.header("authorization");
      return undefined;
    });
    host.kernel.events.on("comment:after-create", (payload) => {
      seen.afterUa = payload.request?.header("user-agent");
      seen.afterCountry = payload.request?.cf?.country;
      seen.afterSource = payload.source;
      if (payload.comment) {
        (payload.comment as CommentDTO).pluginMeta = { internalScore: 0.99 };
        appendCommentMeta(payload.comment, [
          { key: "geo", label: "Tokyo" },
          { key: "os", label: "macOS" },
          { label: "   " },
        ]);
      }
    });

    const req = new Request("https://blog.example/", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "TestBrowser/1.0",
        Cookie: "rin_session=secret",
        Authorization: "Bearer pat_secret",
        "CF-Connecting-IP": "203.0.113.5",
      },
      body: JSON.stringify({
        entryId: 1,
        guestName: "Bob",
        content: "Nice post!",
      }),
    });
    Object.defineProperty(req, "cf", { value: { country: "JP", city: "Tokyo" } });

    const res = await publicApp.fetch(req, { DB: d1 } as never, execCtx);
    expect(res.status).toBe(201);
    const body = (await res.json()) as { comment: CommentDTO };
    expect(seen).toEqual({
      beforeUa: "TestBrowser/1.0",
      beforeCookie: undefined,
      beforeAuth: undefined,
      afterUa: "TestBrowser/1.0",
      afterCountry: "JP",
      afterSource: "public",
    });
    expect(body.comment.meta).toEqual([
      { key: "geo", label: "Tokyo" },
      { key: "os", label: "macOS" },
    ]);
    expect(body.comment.pluginMeta).toBeUndefined();
  });

  test("hydrate-batch-plan runs on public/admin list, and admin lifecycle events emit properly", async () => {
    const { d1, host, publicApp, adminApp, execCtx } = setupDbAndHost();
    const hydrateScopes: string[] = [];
    const lifecycle: Array<{ event: string; data: unknown }> = [];

    host.kernel.events.on("comments:hydrate-batch-plan", ({ scope, applyResults }) => {
      hydrateScopes.push(scope);
      applyResults.push((_res, _off, items) => {
        for (const item of items) {
          item.meta = [{ key: "os", label: `Scope:${scope}` }];
        }
        return 0;
      });
    });
    host.kernel.events.on("comment:after-create", (payload) => {
      lifecycle.push({
        event: "after-create",
        data: { source: payload.source, pagePath: payload.pagePath },
      });
    });
    host.kernel.events.on("comment:after-moderate", (payload) => {
      lifecycle.push({ event: "after-moderate", data: payload.status });
    });
    host.kernel.events.on("comment:after-delete", (payload) => {
      lifecycle.push({ event: "after-delete", data: payload.commentId });
    });
    host.kernel.events.on("comment:after-batch", (payload) => {
      lifecycle.push({
        event: "after-batch",
        data: { action: payload.action, ids: payload.commentIds },
      });
    });

    const createRes = await adminApp.fetch(
      new Request("https://blog.example/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entryId: 1, content: "Admin note", status: "approved" }),
      }),
      { DB: d1 } as never,
      execCtx,
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { comment: CommentDTO };
    expect(lifecycle[0]).toEqual({
      event: "after-create",
      data: { source: "admin", pagePath: undefined },
    });

    const pubList = (await (
      await publicApp.fetch(
        new Request("https://blog.example/?entryId=1"),
        { DB: d1 } as never,
        execCtx,
      )
    ).json()) as { items: CommentDTO[] };
    expect(pubList.items[0]?.meta).toEqual([{ key: "os", label: "Scope:public" }]);

    const admList = (await (
      await adminApp.fetch(new Request("https://blog.example/"), { DB: d1 } as never, execCtx)
    ).json()) as { items: CommentDTO[] };
    expect(admList.items[0]?.meta).toEqual([{ key: "os", label: "Scope:admin" }]);
    expect(hydrateScopes).toEqual(["public", "admin"]);

    await adminApp.fetch(
      new Request(`https://blog.example/${created.comment.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "rejected" }),
      }),
      { DB: d1 } as never,
      execCtx,
    );
    await adminApp.fetch(
      new Request("https://blog.example/batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: [created.comment.id], action: "approve" }),
      }),
      { DB: d1 } as never,
      execCtx,
    );
    await adminApp.fetch(
      new Request(`https://blog.example/${created.comment.id}`, { method: "DELETE" }),
      { DB: d1 } as never,
      execCtx,
    );

    expect(lifecycle.map((l) => l.event)).toEqual([
      "after-create",
      "after-moderate",
      "after-batch",
      "after-delete",
    ]);
  });

  test("SSR renders escaped plain-text comment meta from comment.meta and extras", () => {
    const state: { extras?: Record<string, unknown> } = {};
    appendCommentMetaExtras(state, 1, [{ key: "os", label: "<img src=x onerror=alert(1)>" }]);
    const base: CommentDTO = {
      id: 1,
      entryId: 1,
      parentId: null,
      authorName: "Alice",
      authorAvatar: null,
      authorWebsite: null,
      isRegisteredUser: false,
      content: "Hi",
      status: "approved",
      createdAt: "2026-12-23T00:00:00.000Z",
      meta: [{ key: "geo", label: "Singapore", title: "SG" }],
    };
    const merged = { ...base, meta: resolveCommentMetaItems(base, state.extras) };
    const html = renderNode(
      <StaticComments
        entryId={1}
        comments={[merged]}
        locale="en"
        t={fakeT}
        renderIsland={() => null}
      />,
    );
    expect(html).toContain("data-rin-comment-meta");
    expect(html).toContain("Singapore");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).not.toContain("<img src=x");
  });

  test("appendCommentToThread renders meta text nodes and dispatches rin:comment-appended", () => {
    const events: CustomEvent[] = [];
    class MockNode {}
    class MockEl extends MockNode {
      tagName: string;
      dataset: Record<string, string> = {};
      children: unknown[] = [];
      attrs = new Map<string, string>();
      textContent = "";
      className = "";
      classList = { add: () => {}, remove: () => {}, toggle: () => {} };
      hidden = false;
      constructor(tag: string) {
        super();
        this.tagName = tag.toUpperCase();
      }
      setAttribute(k: string, val: string) {
        this.attrs.set(k, val);
      }
      getAttribute(k: string) {
        return this.attrs.get(k);
      }
      append(...nodes: unknown[]) {
        this.children.push(...nodes);
      }
      appendChild(c: unknown) {
        this.children.push(c);
        return c;
      }
      insertBefore(c: unknown) {
        this.children.unshift(c);
        return c;
      }
      addEventListener() {}
      scrollIntoView() {}
      dispatchEvent(ev: CustomEvent) {
        events.push(ev);
        return true;
      }
    }

    const listEl = new MockEl("ol");
    listEl.dataset.rinCommentSort = "newest";
    const rootEl = new MockEl("section");

    const origDocument = globalThis.document;
    const origNode = (globalThis as { Node?: unknown }).Node;
    (globalThis as { Node?: unknown }).Node = MockNode;
    globalThis.document = {
      createElement: (tag: string) => new MockEl(tag),
      createElementNS: (_ns: string, tag: string) => new MockEl(tag),
      createTextNode: (text: string) => ({ textContent: text }),
      getElementById: () => null,
      querySelector: (sel: string) => {
        if (sel === "[data-rin-comments-root]") return rootEl;
        if (sel === "[data-rin-static-comments]") return listEl;
        return null;
      },
    } as unknown as Document;

    try {
      const ok = appendCommentToThread(
        {
          id: 99,
          entryId: 1,
          parentId: null,
          authorName: "Bob",
          authorAvatar: null,
          authorWebsite: null,
          isRegisteredUser: false,
          content: "Dynamic",
          status: "approved",
          createdAt: "2026-12-23T00:00:00.000Z",
          meta: [{ key: "os", label: "Linux" }],
        },
        fakeT,
        undefined,
        { scroll: false },
      );
      expect(ok).toBe(true);
      expect(events.length).toBe(1);
      const firstEvent = events[0]!;
      expect(firstEvent.type).toBe("rin:comment-appended");
      expect((firstEvent.detail as { comment: CommentDTO }).comment.meta).toEqual([
        { key: "os", label: "Linux" },
      ]);
      const serialized = JSON.stringify(listEl.children);
      expect(serialized).toContain("rin-comment-header");
      expect(serialized).toContain("rin-comment-author-meta");
      expect(serialized).toContain("rin-comment-author-name");
      expect(serialized).toContain("rin-comment-time");
      expect(serialized).toContain("rin-comment-header-actions");
      expect(serialized).toContain("rin-comment-meta-list");
      expect(serialized).toContain("Linux");
    } finally {
      globalThis.document = origDocument;
      (globalThis as { Node?: unknown }).Node = origNode;
    }
  });
});
