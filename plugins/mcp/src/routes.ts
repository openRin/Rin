import { Router, type RouterContext, type RouterExecutionContext } from "@openrin/contracts/router";
import type { McpService } from "@openrin/plugin-kernel/server";
import type { RinEnv, ServerEnv } from "@openrin/server";
import { AppError } from "@openrin/server/errors";
import { canUseMcpTool, type McpToolContext } from "@openrin/server/mcp-helpers";
import { CORE_MCP_TOOLS } from "./core-tools.ts";

const SUPPORTED_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"] as const;
const DEFAULT_PROTOCOL_VERSION = "2025-03-26";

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
  error?: { code: number; message: string; data?: unknown };
}

export type McpAppDispatch = (
  request: Request,
  env: RinEnv,
  execCtx?: RouterExecutionContext,
) => Promise<Response> | Response;

function jsonRpcError(
  id: string | number | null,
  code: number,
  message: string,
  data?: unknown,
): JsonRpcResponse {
  return {
    jsonrpc: "2.0",
    id,
    error: { code, message, ...(data !== undefined ? { data } : {}) },
  };
}

function getExecutionCtx(c: RouterContext<ServerEnv>): RouterExecutionContext | undefined {
  return c.executionCtx;
}

async function handleJsonRpcMessage(
  msg: JsonRpcRequest,
  c: RouterContext<ServerEnv>,
  toolCtx: McpToolContext,
  mcpService?: McpService,
): Promise<{ response: JsonRpcResponse | null; mutated: boolean; cacheScope?: string }> {
  const hasId = msg.id !== undefined;
  const rpcId = hasId ? (msg.id as string | number | null) : null;

  if (msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    return {
      response: jsonRpcError(rpcId, -32600, "Invalid Request"),
      mutated: false,
    };
  }

  if (!hasId) {
    return { response: null, mutated: false };
  }

  const user = c.get("user")!;
  const params = msg.params && typeof msg.params === "object" ? msg.params : {};

  switch (msg.method) {
    case "initialize": {
      const requestedVersion =
        typeof params.protocolVersion === "string" ? params.protocolVersion : "";
      const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(
        requestedVersion as (typeof SUPPORTED_PROTOCOL_VERSIONS)[number],
      )
        ? requestedVersion
        : DEFAULT_PROTOCOL_VERSION;
      return {
        response: {
          jsonrpc: "2.0",
          id: rpcId,
          result: {
            protocolVersion,
            capabilities: {
              tools: { listChanged: false },
            },
            serverInfo: {
              name: "rin-mcp",
              version: "1.0.0",
            },
          },
        },
        mutated: false,
      };
    }

    case "ping": {
      return {
        response: { jsonrpc: "2.0", id: rpcId, result: {} },
        mutated: false,
      };
    }

    case "tools/list": {
      const tools = mcpService
        ? mcpService.listTools(user.role).map((t) => ({
            name: t.name,
            description: t.description,
            inputSchema: t.inputSchema,
          }))
        : CORE_MCP_TOOLS.filter((t) => canUseMcpTool(user.role, t)).map((t) => ({
            name: t.name,
            description: t.description,
            inputSchema: t.inputSchema,
          }));
      return {
        response: {
          jsonrpc: "2.0",
          id: rpcId,
          result: { tools },
        },
        mutated: false,
      };
    }

    case "tools/call": {
      const toolName = typeof params.name === "string" ? params.name : "";
      if (!toolName) {
        return {
          response: jsonRpcError(rpcId, -32602, "Missing tool name"),
          mutated: false,
        };
      }
      const args =
        params.arguments && typeof params.arguments === "object"
          ? (params.arguments as Record<string, unknown>)
          : {};
      const outcome = mcpService
        ? await mcpService.executeTool(toolName, args, {
            origin: toolCtx.origin,
            headers: toolCtx.headers,
            user: toolCtx.user,
            authMode: toolCtx.authMode,
            sessionId: toolCtx.sessionId,
            rawDb: toolCtx.rawDb as never,
            internalFetch: toolCtx.internalFetch,
          })
        : await (CORE_MCP_TOOLS.find((t) => t.name === toolName)?.execute(args, toolCtx) ?? null);
      if (!outcome) {
        return {
          response: jsonRpcError(rpcId, -32601, `Unknown tool: ${toolName}`),
          mutated: false,
        };
      }
      return {
        response: {
          jsonrpc: "2.0",
          id: rpcId,
          result: {
            content: [{ type: "text", text: JSON.stringify(outcome.data) }],
            ...(outcome.isError ? { isError: true } : {}),
          },
        },
        mutated: Boolean(outcome.mutated && !outcome.isError),
        ...(outcome.cacheScope ? { cacheScope: outcome.cacheScope } : {}),
      };
    }

    default:
      return {
        response: jsonRpcError(rpcId, -32601, `Method not found: ${msg.method}`),
        mutated: false,
      };
  }
}

export function createMcpRoutes(dispatch: McpAppDispatch, mcpService?: McpService) {
  const app = new Router<ServerEnv>();

  app.use("*", async (c, next) => {
    if (!c.get("user")) {
      c.header("WWW-Authenticate", "Bearer");
      throw new AppError("UNAUTHORIZED", 401, "auth.required");
    }
    return next();
  });

  app.get("/", (c) => {
    c.header("Allow", "POST, DELETE, OPTIONS");
    return c.text("Method Not Allowed", 405);
  });

  app.delete("/", (c) => c.body(null, 204));

  app.post("/", async (c) => {
    let payload: unknown;
    try {
      payload = await c.req.json();
    } catch {
      return c.json(jsonRpcError(null, -32700, "Parse error"), 400);
    }

    const origin = new URL(c.req.url).origin;
    const execCtx = getExecutionCtx(c);
    const toolCtx: McpToolContext = {
      origin,
      headers: c.req.raw.headers,
      user: c.get("user") ?? null,
      authMode: c.get("authMode") ?? null,
      sessionId: c.get("sessionId") ?? null,
      db: c.get("db"),
      rawDb: c.get("rawDb"),
      internalFetch: (request) => Promise.resolve(dispatch(request, c.env, execCtx)),
    };

    if (Array.isArray(payload)) {
      if (payload.length === 0) {
        return c.json(jsonRpcError(null, -32600, "Invalid Request"), 400);
      }
      const responses: JsonRpcResponse[] = [];
      let mutated = false;
      const scopes = new Set<string>();
      for (const item of payload) {
        const msg =
          item && typeof item === "object" ? (item as JsonRpcRequest) : ({} as JsonRpcRequest);
        const res = await handleJsonRpcMessage(msg, c, toolCtx, mcpService);
        if (res.mutated) {
          mutated = true;
          if (res.cacheScope) scopes.add(res.cacheScope);
        }
        if (res.response) responses.push(res.response);
      }
      if (mutated) {
        c.header("X-Rin-Mutated", "1");
        const nonNone = [...scopes].filter((s) => s !== "none");
        if (scopes.size > 0 && nonNone.length === 0) {
          c.header("X-Rin-Cache-Scope", "none");
        } else if (nonNone.length === 1 && nonNone.length === scopes.size) {
          c.header("X-Rin-Cache-Scope", nonNone[0]!);
        }
      }
      if (responses.length === 0) return c.body(null, 202);
      return c.json(responses);
    }

    if (!payload || typeof payload !== "object") {
      return c.json(jsonRpcError(null, -32600, "Invalid Request"), 400);
    }

    const res = await handleJsonRpcMessage(payload as JsonRpcRequest, c, toolCtx, mcpService);
    if (res.mutated) {
      c.header("X-Rin-Mutated", "1");
      if (res.cacheScope) c.header("X-Rin-Cache-Scope", res.cacheScope);
    }
    if (!res.response) return c.body(null, 202);
    return c.json(res.response);
  });

  return app;
}
