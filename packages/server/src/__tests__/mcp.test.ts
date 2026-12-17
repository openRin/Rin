import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ApiErrorResponse, AuthTokenResponse, CreatePatResponse } from "@openrin/contracts";
import { createApiApp, type RinEnv } from "../index.ts";
import { createSqliteD1Mock } from "./d1-mock.ts";
import { createMockTaskQueue, drainMockTaskQueue, TEST_BUILTIN_PLUGINS } from "./test-plugins.ts";

async function bootstrapMcpTest() {
  const sqlite = new Database(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  sqlite.exec(
    readFileSync(
      resolve(import.meta.dir, "../../../../node_modules/@openrin/db/migrations/0000_init.sql"),
      "utf8",
    ),
  );
  sqlite.exec(
    readFileSync(
      resolve(
        import.meta.dir,
        "../../../../node_modules/@openrin/db/migrations/0001_moment_translations.sql",
      ),
      "utf8",
    ),
  );
  sqlite.exec(
    readFileSync(
      resolve(
        import.meta.dir,
        "../../../../node_modules/@openrin/db/migrations/0002_entry_translation_order.sql",
      ),
      "utf8",
    ),
  );
  sqlite.exec(
    readFileSync(
      resolve(
        import.meta.dir,
        "../../../../node_modules/@openrin/db/migrations/0005_media_variants.sql",
      ),
      "utf8",
    ),
  );

  const mockQueue = createMockTaskQueue();
  const env: RinEnv = { DB: createSqliteD1Mock(sqlite), TASK_QUEUE: mockQueue.binding };
  const api = createApiApp({ plugins: TEST_BUILTIN_PLUGINS });
  const req = async (path: string, init?: RequestInit) => {
    const res = await api.fetch(new Request(`https://rin.example${path}`, init), env);
    if (mockQueue.messages.length > 0) {
      await drainMockTaskQueue(mockQueue, env);
    }
    return res;
  };

  const setupRes = await req("/v1/setup", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      siteName: "Rin MCP Test",
      defaultLocale: "en",
      username: "admin",
      password: "supersecretpassword",
      mode: "token",
    }),
  });
  expect(setupRes.status).toBe(201);
  const setup = (await setupRes.json()) as AuthTokenResponse;
  const adminBearer = setup.accessToken!;

  const patRes = await req("/v1/tokens", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${adminBearer}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ name: "MCP Admin" }),
  });
  expect(patRes.status).toBe(201);
  const adminPat = ((await patRes.json()) as CreatePatResponse).token;

  const memberRes = await req("/v1/users", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${adminBearer}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      username: "reader",
      password: "memberpassword",
      role: "member",
    }),
  });
  expect(memberRes.status).toBe(201);

  const memberLoginRes = await req("/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      username: "reader",
      password: "memberpassword",
      mode: "token",
    }),
  });
  const memberBearer = ((await memberLoginRes.json()) as AuthTokenResponse).accessToken!;

  const memberPatRes = await req("/v1/tokens", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${memberBearer}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ name: "MCP Member" }),
  });
  expect(memberPatRes.status).toBe(201);
  const memberPat = ((await memberPatRes.json()) as CreatePatResponse).token;

  return { req, sqlite, adminPat, memberPat };
}

describe("Built-in Streamable HTTP MCP Server (/mcp)", () => {
  test("enforces auth, HTTP methods, and localized 401 responses", async () => {
    const { req, adminPat } = await bootstrapMcpTest();

    const unauthRes = await req("/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Accept-Language": "zh-CN",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    expect(unauthRes.status).toBe(401);
    expect(unauthRes.headers.get("WWW-Authenticate")).toBe("Bearer");
    expect(((await unauthRes.json()) as ApiErrorResponse).error.message).toBe("请先登录");

    const getRes = await req("/mcp", {
      method: "GET",
      headers: { Authorization: `Bearer ${adminPat}` },
    });
    expect(getRes.status).toBe(405);
    expect(getRes.headers.get("Allow")).toBe("POST, DELETE, OPTIONS");

    const delRes = await req("/mcp", {
      method: "DELETE",
      headers: { Authorization: `Bearer ${adminPat}` },
    });
    expect(delRes.status).toBe(204);
  });

  test("handles initialize, notifications, tools/list RBAC filtering, and tools/call end-to-end", async () => {
    const { req, sqlite, adminPat, memberPat } = await bootstrapMcpTest();

    const mcp = (token: string, body: unknown, extraHeaders?: Record<string, string>) =>
      req("/mcp", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          ...extraHeaders,
        },
        body: JSON.stringify(body),
      });

    const initRes = await mcp(adminPat, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "test-client", version: "1.0.0" },
      },
    });
    expect(initRes.status).toBe(200);
    const initJson = (await initRes.json()) as {
      result: { protocolVersion: string; serverInfo: { name: string } };
    };
    expect(initJson.result.protocolVersion).toBe("2025-03-26");
    expect(initJson.result.serverInfo.name).toBe("rin-mcp");

    const notifRes = await mcp(adminPat, {
      jsonrpc: "2.0",
      method: "notifications/initialized",
    });
    expect(notifRes.status).toBe(202);

    const adminToolsRes = await mcp(adminPat, { jsonrpc: "2.0", id: 2, method: "tools/list" });
    const adminTools = (
      (await adminToolsRes.json()) as { result: { tools: Array<{ name: string }> } }
    ).result.tools.map((t) => t.name);
    expect(adminTools).toContain("create_entry");
    expect(adminTools).toContain("get_analytics_overview");

    const memberToolsRes = await mcp(memberPat, { jsonrpc: "2.0", id: 3, method: "tools/list" });
    const memberTools = (
      (await memberToolsRes.json()) as { result: { tools: Array<{ name: string }> } }
    ).result.tools.map((t) => t.name);
    expect(memberTools).toContain("get_site_info");
    expect(memberTools).toContain("search_entries");
    expect(memberTools).not.toContain("create_entry");

    const deniedRes = await mcp(memberPat, {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: {
        name: "create_entry",
        arguments: { slug: "blocked", title: "Blocked", contentMd: "Nope" },
      },
    });
    expect(deniedRes.status).toBe(200);
    expect(deniedRes.headers.get("X-Rin-Mutated")).toBeNull();
    const deniedJson = (await deniedRes.json()) as {
      result: { isError?: boolean; content: Array<{ text: string }> };
    };
    expect(deniedJson.result.isError).toBe(true);

    const createRes = await mcp(adminPat, {
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: {
        name: "create_entry",
        arguments: {
          slug: "mcp-post",
          status: "published",
          title: "Created via MCP",
          contentMd: "Hello MCP world",
        },
      },
    });
    expect(createRes.status).toBe(200);
    expect(createRes.headers.get("X-Rin-Mutated")).toBe("1");
    const createJson = (await createRes.json()) as {
      result: { isError?: boolean; content: Array<{ text: string }> };
    };
    expect(createJson.result.isError).toBeUndefined();
    const created = JSON.parse(createJson.result.content[0]!.text) as { id: number; slug: string };
    expect(created.slug).toBe("mcp-post");

    const updateRes = await mcp(adminPat, {
      jsonrpc: "2.0",
      id: 6,
      method: "tools/call",
      params: {
        name: "update_entry",
        arguments: {
          id: created.id,
          title: "Updated via MCP",
          publishedAt: "2022-02-12T03:28:52Z",
        },
      },
    });
    expect(updateRes.headers.get("X-Rin-Mutated")).toBe("1");

    const getEntryRes = await mcp(adminPat, {
      jsonrpc: "2.0",
      id: 7,
      method: "tools/call",
      params: { name: "get_entry", arguments: { id: created.id } },
    });
    expect(getEntryRes.headers.get("X-Rin-Mutated")).toBeNull();
    const entryDetail = JSON.parse(
      ((await getEntryRes.json()) as { result: { content: Array<{ text: string }> } }).result
        .content[0]!.text,
    ) as { publishedAt: string | null; translations: Array<{ title: string }> };
    expect(entryDetail.publishedAt).toBe("2022-02-12T03:28:52.000Z");
    expect(entryDetail.translations[0]?.title).toBe("Updated via MCP");

    const momentRes = await mcp(adminPat, {
      jsonrpc: "2.0",
      id: 8,
      method: "tools/call",
      params: { name: "create_moment", arguments: { contentMd: "Quick MCP note" } },
    });
    expect(momentRes.headers.get("X-Rin-Mutated")).toBe("1");

    const row = sqlite
      .query("SELECT last_used_at FROM api_tokens WHERE name = 'MCP Admin'")
      .get() as { last_used_at: string | null } | null;
    expect(row?.last_used_at).toBeTruthy();
  });

  test("supports pagination, opt-in heavy fields, compact JSON, and REST backward compatibility", async () => {
    const { req, sqlite, adminPat } = await bootstrapMcpTest();

    const callTool = async (id: number, name: string, args: Record<string, unknown> = {}) => {
      const res = await req("/mcp", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${adminPat}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      });
      expect(res.status).toBe(200);
      const json = (await res.json()) as {
        result: { isError?: boolean; content: Array<{ text: string }> };
      };
      expect(json.result.isError).toBeUndefined();
      const text = json.result.content[0]!.text;
      expect(text).not.toContain("\n  ");
      return JSON.parse(text) as Record<string, unknown>;
    };

    // 1. Entries + Search pagination + get_entry opt-in fields
    const entry1 = await callTool(10, "create_entry", {
      slug: "page-alpha",
      status: "published",
      translations: [
        {
          locale: "en",
          title: "Alpha Pagination Guide",
          summary: "Alpha summary",
          contentMd: "# Heading One\n\nPagination keyword alpha",
        },
        {
          locale: "zh-CN",
          title: "Alpha 分页指南",
          summary: "中文摘要",
          contentMd: "# 第一节\n\n分页内容",
        },
      ],
    });
    const entry1Id = Number(entry1.id);

    await callTool(11, "create_entry", {
      slug: "page-beta",
      status: "published",
      title: "Beta Pagination Guide",
      contentMd: "# Beta\n\nPagination keyword beta",
    });
    await callTool(12, "create_entry", {
      slug: "page-gamma",
      status: "draft",
      title: "Gamma Draft",
      contentMd: "Draft only",
    });

    const entriesPage1 = await callTool(13, "list_entries", {
      status: "published",
      limit: 1,
      offset: 0,
    });
    expect(entriesPage1.total).toBe(2);
    expect(entriesPage1.limit).toBe(1);
    expect(entriesPage1.offset).toBe(0);
    expect(entriesPage1.hasMore).toBe(true);
    expect(entriesPage1.nextOffset).toBe(1);
    expect((entriesPage1.items as unknown[]).length).toBe(1);

    const entriesPage2 = await callTool(14, "list_entries", {
      status: "published",
      limit: 1,
      offset: 1,
    });
    expect(entriesPage2.total).toBe(2);
    expect(entriesPage2.hasMore).toBe(false);
    expect(entriesPage2.nextOffset).toBeNull();
    expect((entriesPage2.items as unknown[]).length).toBe(1);

    const searchPage1 = await callTool(15, "search_entries", {
      q: "Pagination",
      limit: 1,
      offset: 0,
    });
    expect(searchPage1.total).toBe(2);
    expect(searchPage1.hasMore).toBe(true);
    expect(searchPage1.nextOffset).toBe(1);
    expect((searchPage1.items as unknown[]).length).toBe(1);

    const entryDefault = await callTool(16, "get_entry", { id: entry1Id });
    expect(entryDefault.availableLocales).toEqual(["en", "zh-CN"]);
    const defaultTranslations = entryDefault.translations as Array<Record<string, unknown>>;
    expect(defaultTranslations.length).toBe(2);
    expect(defaultTranslations[0]?.renderedHtml).toBeUndefined();
    expect(defaultTranslations[0]?.toc).toBeUndefined();

    const entryFiltered = await callTool(17, "get_entry", {
      id: entry1Id,
      locale: "zh-CN",
      includeRenderedHtml: true,
      includeToc: true,
    });
    expect(entryFiltered.availableLocales).toEqual(["en", "zh-CN"]);
    const filteredTranslations = entryFiltered.translations as Array<Record<string, unknown>>;
    expect(filteredTranslations.length).toBe(1);
    expect(filteredTranslations[0]?.locale).toBe("zh-CN");
    expect(typeof filteredTranslations[0]?.renderedHtml).toBe("string");
    expect(Array.isArray(filteredTranslations[0]?.toc)).toBe(true);

    // 2. Moments pagination + opt-in renderedHtml / translations
    await req("/v1/moments", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminPat}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        contentMd: "Moment one",
        translations: { "zh-CN": { contentMd: "动态一" } },
      }),
    });
    await req("/v1/moments", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminPat}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ contentMd: "Moment two" }),
    });

    const momentsDefault = await callTool(18, "list_moments", { limit: 1, offset: 0 });
    expect(momentsDefault.total).toBe(2);
    expect(momentsDefault.hasMore).toBe(true);
    expect(momentsDefault.nextOffset).toBe(1);
    const firstMomentDefault = (momentsDefault.items as Array<Record<string, unknown>>)[0]!;
    expect(firstMomentDefault.renderedHtml).toBeUndefined();
    expect(firstMomentDefault.translations).toBeUndefined();

    const momentsPage2 = await callTool(19, "list_moments", {
      limit: 1,
      offset: 1,
      includeTranslations: true,
      includeRenderedHtml: true,
    });
    expect(momentsPage2.hasMore).toBe(false);
    expect(momentsPage2.nextOffset).toBeNull();
    const momentWithFields = (momentsPage2.items as Array<Record<string, unknown>>)[0]!;
    expect(typeof momentWithFields.renderedHtml).toBe("string");
    expect(typeof momentWithFields.translations).toBe("object");

    // 3. Comments pagination + entryId/status filter
    sqlite.exec(`
      INSERT INTO comments (entry_id, guest_name, guest_email, guest_website, content, status)
      VALUES
        (${entry1Id}, 'Alice', 'alice@example.com', '', 'First pending', 'pending'),
        (${entry1Id}, 'Bob', 'bob@example.com', '', 'Second pending', 'pending'),
        (${entry1Id}, 'Carol', 'carol@example.com', '', 'Approved one', 'approved');
    `);
    const commentsPage1 = await callTool(20, "list_comments", {
      status: "pending",
      entryId: entry1Id,
      limit: 1,
      offset: 0,
    });
    expect(commentsPage1.total).toBe(2);
    expect(commentsPage1.hasMore).toBe(true);
    expect(commentsPage1.nextOffset).toBe(1);

    // 4. Friends pagination + status filter
    await callTool(21, "create_friend", {
      name: "Friend One",
      siteUrl: "https://one.example",
      avatarUrl: "https://one.example/avatar.png",
      status: "approved",
    });
    await callTool(22, "create_friend", {
      name: "Friend Two",
      siteUrl: "https://two.example",
      avatarUrl: "https://two.example/avatar.png",
      status: "approved",
    });
    await callTool(23, "create_friend", {
      name: "Friend Pending",
      siteUrl: "https://three.example",
      avatarUrl: "https://three.example/avatar.png",
      status: "pending",
    });

    const friendsPage1 = await callTool(24, "list_friends", {
      status: "approved",
      limit: 1,
      offset: 0,
    });
    expect(friendsPage1.total).toBe(2);
    expect(friendsPage1.hasMore).toBe(true);
    expect(friendsPage1.nextOffset).toBe(1);

    // 5. Media pagination + opt-in references/variants
    sqlite.exec(`
      INSERT INTO media_assets (id, key, url, mime_type, size_bytes, storage_backend, uploader_id)
      VALUES
        (101, 'img-1.webp', '/blob/img-1.webp', 'image/webp', 1200, 'r2', 1),
        (102, 'img-2.webp', '/blob/img-2.webp', 'image/webp', 2400, 'r2', 1);
      INSERT INTO media_variants (asset_id, preset, width, height, key, url, mime_type, size_bytes)
      VALUES
        (102, 'md', 800, 600, 'img-2-md.webp', '/blob/img-2-md.webp', 'image/webp', 600);
      UPDATE entries SET cover_image = '/blob/img-2.webp' WHERE id = ${entry1Id};
    `);

    const mediaDefault = await callTool(25, "list_media", { limit: 1, offset: 0 });
    expect(mediaDefault.total).toBe(2);
    expect(mediaDefault.hasMore).toBe(true);
    expect(mediaDefault.nextOffset).toBe(1);
    const firstMedia = (mediaDefault.items as Array<Record<string, unknown>>)[0]!;
    expect(firstMedia.id).toBe(102);
    expect(firstMedia.referenceCount).toBe(1);
    expect(firstMedia.variantCount).toBe(1);
    expect(firstMedia.references).toBeUndefined();
    expect(firstMedia.variants).toBeUndefined();

    const mediaExpanded = await callTool(26, "list_media", {
      limit: 1,
      offset: 0,
      includeReferences: true,
      includeVariants: true,
    });
    const expandedMedia = (mediaExpanded.items as Array<Record<string, unknown>>)[0]!;
    expect(Array.isArray(expandedMedia.references)).toBe(true);
    expect(Array.isArray(expandedMedia.variants)).toBe(true);

    // 6. REST backward compatibility (omitting limit/offset returns all items + total)
    const restEntriesRes = await req("/v1/admin/entries", {
      headers: { Authorization: `Bearer ${adminPat}` },
    });
    const restEntries = (await restEntriesRes.json()) as { items: unknown[]; total: number };
    expect(restEntries.items.length).toBe(3);
    expect(restEntries.total).toBe(3);

    const restFriendsRes = await req("/v1/admin/friends", {
      headers: { Authorization: `Bearer ${adminPat}` },
    });
    const restFriends = (await restFriendsRes.json()) as { items: unknown[]; total: number };
    expect(restFriends.items.length).toBe(3);
    expect(restFriends.total).toBe(3);
  });
});
