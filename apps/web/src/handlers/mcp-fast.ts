import { Buffer } from "node:buffer";
import type { Role, UserStatus } from "@openrin/contracts";
import { getReadSession } from "@openrin/core/fast-reader";
import type { RinEnv } from "@openrin/server";
import { listMcpToolsForRoleAndModules, PLUGIN_MCP_TOOL_OWNERS } from "@openrin/server/mcp-catalog";
import { API_AOT_DISPATCH } from "../generated/api-dispatch.ts";

const SUPPORTED_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"] as const;
const DEFAULT_PROTOCOL_VERSION = "2025-03-26";
const PAT_LAST_USED_THROTTLE_MS = 60_000;
const patLastUsedByDb = new WeakMap<D1Database, Map<number, number>>();
const encoder = new TextEncoder();

interface JsonRpcRequest {
  jsonrpc?: unknown;
  id?: string | number | null;
  method?: unknown;
  params?: Record<string, unknown>;
}

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
}

interface PatFastRow {
  token_id: number;
  expires_at: string | null;
  role: Role;
  status: UserStatus;
}

async function sha256HexFast(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(input));
  return Buffer.from(digest).toString("hex");
}

function shouldTouchPat(d1: D1Database, tokenId: number, nowMs: number): boolean {
  let map = patLastUsedByDb.get(d1);
  if (!map) {
    map = new Map();
    patLastUsedByDb.set(d1, map);
  }
  const prev = map.get(tokenId) ?? 0;
  if (nowMs - prev < PAT_LAST_USED_THROTTLE_MS) return false;
  map.set(tokenId, nowMs);
  return true;
}

const KNOWN_CATALOG_OWNERS = new Set(Object.values(PLUGIN_MCP_TOOL_OWNERS));

function hasUncatalogedMcpPlugin(bundledMcpIds: ReadonlySet<string>): boolean {
  for (const id of bundledMcpIds) {
    if (id !== "mcp" && !KNOWN_CATALOG_OWNERS.has(id)) {
      return true;
    }
  }
  return false;
}

function isToolsListRequest(payload: unknown): boolean {
  const items = Array.isArray(payload) ? payload : [payload];
  return items.some(
    (item) =>
      item && typeof item === "object" && (item as { method?: unknown }).method === "tools/list",
  );
}

function isFastPathMessage(item: unknown): item is JsonRpcRequest {
  if (!item || typeof item !== "object" || Array.isArray(item)) return false;
  const msg = item as JsonRpcRequest;
  if (msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return false;
  if (msg.id === undefined) return true;
  return msg.method === "initialize" || msg.method === "ping" || msg.method === "tools/list";
}

function processFastMessage(
  msg: JsonRpcRequest,
  role: Role,
  moduleStates: Readonly<Record<string, boolean>>,
  bundledMcpIds: ReadonlySet<string>,
): JsonRpcResponse | null {
  if (msg.id === undefined) return null;
  const rpcId = msg.id as string | number | null;
  const params = msg.params && typeof msg.params === "object" ? msg.params : {};

  if (msg.method === "initialize") {
    const requestedVersion =
      typeof params.protocolVersion === "string" ? params.protocolVersion : "";
    const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(
      requestedVersion as (typeof SUPPORTED_PROTOCOL_VERSIONS)[number],
    )
      ? requestedVersion
      : DEFAULT_PROTOCOL_VERSION;
    return {
      jsonrpc: "2.0",
      id: rpcId,
      result: {
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "rin-mcp", version: "1.0.0" },
      },
    };
  }

  if (msg.method === "ping") {
    return { jsonrpc: "2.0", id: rpcId, result: {} };
  }

  return {
    jsonrpc: "2.0",
    id: rpcId,
    result: {
      tools: listMcpToolsForRoleAndModules(role, moduleStates, bundledMcpIds),
    },
  };
}

function jsonRes(data: unknown, status: number, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=UTF-8",
      ...headers,
    },
  });
}

async function fallbackToApi(
  request: Request,
  bodyText: string,
  env: RinEnv,
  ctx?: ExecutionContext,
): Promise<Response> {
  const { handleApiRequest } = await import("./api.ts");
  const cloned = new Request(request.url, {
    method: request.method,
    headers: request.headers,
    body: bodyText,
  });
  return handleApiRequest(cloned, env, ctx);
}

export async function handleMcpFastRequest(
  request: Request,
  env: RinEnv,
  ctx?: ExecutionContext,
): Promise<Response> {
  const authHeader = request.headers.get("Authorization");
  if (!authHeader) {
    if (request.headers.get("cookie")?.includes("rin_session=")) {
      const bodyText = await request.text();
      return fallbackToApi(request, bodyText, env, ctx);
    }
    return jsonRes({ error: { code: "UNAUTHORIZED", message: "Authentication required" } }, 401, {
      "WWW-Authenticate": "Bearer",
    });
  }
  if (!authHeader.startsWith("Bearer rin_pat_")) {
    const bodyText = await request.text();
    return fallbackToApi(request, bodyText, env, ctx);
  }

  const bodyText = await request.text();
  let payload: unknown;
  try {
    payload = JSON.parse(bodyText);
  } catch {
    return jsonRes(
      { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } },
      400,
    );
  }

  const batchItems = Array.isArray(payload) ? (payload as unknown[]) : null;
  const canFastHandle = batchItems
    ? batchItems.length > 0 && batchItems.every(isFastPathMessage)
    : isFastPathMessage(payload);
  if (!canFastHandle) {
    return fallbackToApi(request, bodyText, env, ctx);
  }

  const token = authHeader.slice(7).trim();
  const tokenHash = await sha256HexFast(token);
  const nowIso = new Date().toISOString();

  const session = getReadSession(env.DB);
  const [patRes, modRes] = await session.batch([
    session
      .prepare(
        "SELECT t.id AS token_id, t.expires_at, u.role, u.status " +
          "FROM api_tokens t INNER JOIN users u ON t.user_id = u.id WHERE t.token_hash = ? LIMIT 1",
      )
      .bind(tokenHash),
    session
      .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
      .bind("modules.states"),
  ]);

  const hit = (patRes?.results?.[0] as PatFastRow | undefined) ?? null;
  if (hit?.status !== "active" || (hit.expires_at && hit.expires_at <= nowIso)) {
    return jsonRes({ error: { code: "UNAUTHORIZED", message: "Authentication required" } }, 401, {
      "WWW-Authenticate": "Bearer",
    });
  }

  const rawModules = (modRes?.results?.[0] as { value_json?: string } | undefined)?.value_json;
  const moduleStates: Record<string, boolean> = {};
  if (rawModules) {
    try {
      const parsed = JSON.parse(rawModules);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        Object.assign(moduleStates, parsed);
      }
    } catch {
      // Ignore malformed modules.states
    }
  }
  if (env.RIN_FORCE_PLUGINS) {
    for (const id of env.RIN_FORCE_PLUGINS.split(/[,;\s]+/)) {
      const clean = id.trim();
      if (clean) moduleStates[clean] = true;
    }
  }

  const bundledMcpIds = new Set(API_AOT_DISPATCH.resolveRoutePluginIds("/mcp"));
  if (!bundledMcpIds.has("mcp") || moduleStates.mcp === false) {
    return jsonRes({ error: { code: "NOT_FOUND", message: "API endpoint not found" } }, 404);
  }
  if (hasUncatalogedMcpPlugin(bundledMcpIds) && isToolsListRequest(payload)) {
    return fallbackToApi(request, bodyText, env, ctx);
  }

  if (shouldTouchPat(env.DB, hit.token_id, Date.now())) {
    await env.DB.prepare("UPDATE api_tokens SET last_used_at = ? WHERE id = ?")
      .bind(nowIso, hit.token_id)
      .run()
      .catch(() => {});
  }

  if (batchItems) {
    const responses: JsonRpcResponse[] = [];
    for (const item of batchItems as JsonRpcRequest[]) {
      const res = processFastMessage(item, hit.role, moduleStates, bundledMcpIds);
      if (res) responses.push(res);
    }
    if (responses.length === 0) return new Response(null, { status: 202 });
    return jsonRes(responses, 200);
  }

  const res = processFastMessage(payload as JsonRpcRequest, hit.role, moduleStates, bundledMcpIds);
  if (!res) return new Response(null, { status: 202 });
  return jsonRes(res, 200);
}
