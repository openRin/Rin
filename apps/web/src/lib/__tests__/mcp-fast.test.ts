import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { RinEnv } from "@openrin/server";
import { MCP_TOOL_CATALOG } from "@openrin/server/mcp-catalog";
import { CORE_MCP_TOOLS, getPluginMcpTools } from "@openrin/server/mcp-tools";
import { createSqliteD1Mock } from "../../../../../packages/server/src/__tests__/d1-mock.ts";
import { sha256Hex } from "../../../../../packages/server/src/crypto.ts";
import { handleMcpFastRequest } from "../../handlers/mcp-fast.ts";

async function setupMcpFastEnv(moduleStates: Record<string, boolean> = {}) {
  const sqlite = new Database(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  for (const file of [
    "0000_init.sql",
    "0001_moment_translations.sql",
    "0002_entry_translation_order.sql",
    "0003_analytics_timeseries.sql",
    "0004_default_show_untranslated.sql",
    "0005_media_variants.sql",
    "0006_plugin_storage.sql",
    "0007_edge_static_engine.sql",
    "0008_perf_indexes.sql",
  ]) {
    sqlite.exec(
      readFileSync(
        resolve(import.meta.dir, `../../../../../node_modules/@openrin/db/migrations/${file}`),
        "utf8",
      ),
    );
  }

  const now = new Date().toISOString();
  const adminPat = "rin_pat_mcp_fast_admin_001";
  const viewerPat = "rin_pat_mcp_fast_viewer_001";
  const [adminHash, viewerHash] = await Promise.all([sha256Hex(adminPat), sha256Hex(viewerPat)]);

  sqlite
    .prepare(
      "INSERT INTO users (id, username, display_name, password_hash, role, status, created_at, updated_at) VALUES (1, 'admin', 'Admin', 'h', 'admin', 'active', ?, ?), (2, 'viewer', 'Viewer', 'h', 'viewer', 'active', ?, ?)",
    )
    .run(now, now, now, now);
  sqlite
    .prepare(
      "INSERT INTO api_tokens (id, user_id, name, token_hash, prefix, scopes_json, created_at) VALUES (1, 1, 'admin', ?, 'rin_pat_', '[\"*\"]', ?), (2, 2, 'viewer', ?, 'rin_pat_', '[\"*\"]', ?)",
    )
    .run(adminHash, now, viewerHash, now);
  sqlite
    .prepare(
      "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES ('site.initialized', 'true', 1, ?), ('modules.states', ?, 1, ?)",
    )
    .run(now, JSON.stringify(moduleStates), now);

  const env: RinEnv = { DB: createSqliteD1Mock(sqlite), JWT_SECRET: "mcp-fast-secret" };
  return { env, adminPat, viewerPat };
}

describe("MCP Fast Path & Tool Catalog", () => {
  test("MCP_TOOL_CATALOG matches CORE_MCP_TOOLS + plugin tools", () => {
    const combined = new Set([
      ...CORE_MCP_TOOLS.map((t) => t.name),
      ...["entries", "media", "search", "moments", "comments", "friends", "analytics"].flatMap(
        (id) => getPluginMcpTools(id).map((t) => t.name),
      ),
    ]);
    expect(combined.size).toBe(MCP_TOOL_CATALOG.length);
    for (const item of MCP_TOOL_CATALOG) {
      expect(combined.has(item.name)).toBe(true);
    }
  });

  test("handles initialize, ping, tools/list, auth errors, disabled mcp, and tools/call fallback", async () => {
    const { env, adminPat, viewerPat } = await setupMcpFastEnv({ comments: false });

    const call = (body: unknown, token?: string) =>
      handleMcpFastRequest(
        new Request("http://localhost/api/mcp", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify(body),
        }),
        env,
      );

    // 401 when unauthenticated
    expect((await call({ jsonrpc: "2.0", id: 1, method: "tools/list" })).status).toBe(401);
    expect(
      (await call({ jsonrpc: "2.0", id: 1, method: "tools/list" }, "rin_pat_bad")).status,
    ).toBe(401);

    // initialize + ping
    const initRes = await call(
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } },
      adminPat,
    );
    expect(initRes.status).toBe(200);
    expect(
      ((await initRes.json()) as { result: { protocolVersion: string } }).result.protocolVersion,
    ).toBe("2025-06-18");

    const pingRes = await call({ jsonrpc: "2.0", id: 2, method: "ping" }, adminPat);
    expect(pingRes.status).toBe(200);
    expect(await pingRes.json()).toEqual({ jsonrpc: "2.0", id: 2, result: {} });

    // tools/list for admin filters out disabled comments plugin
    const adminList = await call({ jsonrpc: "2.0", id: 3, method: "tools/list" }, adminPat);
    expect(adminList.status).toBe(200);
    const adminTools = (
      (await adminList.json()) as { result: { tools: Array<{ name: string }> } }
    ).result.tools.map((t) => t.name);
    expect(adminTools).toContain("list_entries");
    expect(adminTools).toContain("search_entries");
    expect(adminTools).not.toContain("list_comments");

    // tools/list for viewer only includes public/permitted tools
    const viewerList = await call({ jsonrpc: "2.0", id: 4, method: "tools/list" }, viewerPat);
    const viewerTools = (
      (await viewerList.json()) as { result: { tools: Array<{ name: string }> } }
    ).result.tools.map((t) => t.name);
    expect(viewerTools).toContain("get_site_info");
    expect(viewerTools).toContain("search_entries");
    expect(viewerTools).not.toContain("create_entry");

    // tools/call falls back cleanly to full API router
    const callToolRes = await call(
      {
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: { name: "get_site_info", arguments: {} },
      },
      adminPat,
    );
    expect(callToolRes.status).toBe(200);
    const callToolJson = (await callToolRes.json()) as {
      result: { content: Array<{ text: string }> };
    };
    expect(JSON.parse(callToolJson.result.content[0]!.text).me.user.username).toBe("admin");

    // 404 when mcp plugin is disabled
    const disabled = await setupMcpFastEnv({ mcp: false });
    const res404 = await handleMcpFastRequest(
      new Request("http://localhost/api/mcp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${disabled.adminPat}`,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 6, method: "tools/list" }),
      }),
      disabled.env,
    );
    expect(res404.status).toBe(404);
  });
});
