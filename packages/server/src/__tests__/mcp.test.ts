import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ApiErrorResponse, AuthTokenResponse, CreatePatResponse } from "@openrin/contracts";
import { createApiApp, type RinEnv } from "../index.ts";
import { createSqliteD1Mock } from "./d1-mock.ts";

async function bootstrapMcpTest() {
  const sqlite = new Database(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  sqlite.exec(
    readFileSync(resolve(import.meta.dir, "../../../db/migrations/0000_init.sql"), "utf8"),
  );
  sqlite.exec(
    readFileSync(
      resolve(import.meta.dir, "../../../db/migrations/0001_moment_translations.sql"),
      "utf8",
    ),
  );
  sqlite.exec(
    readFileSync(
      resolve(import.meta.dir, "../../../db/migrations/0002_entry_translation_order.sql"),
      "utf8",
    ),
  );

  const env: RinEnv = { DB: createSqliteD1Mock(sqlite) };
  const api = createApiApp();
  const req = (path: string, init?: RequestInit) =>
    api.fetch(new Request(`https://rin.example${path}`, init), env);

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
        arguments: { id: created.id, title: "Updated via MCP" },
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
    ) as { translations: Array<{ title: string }> };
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
});
