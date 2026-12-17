import type { Permission, Role, UserDTO } from "@openrin/contracts";
import { hasPermission } from "@openrin/core";
import type { RinDatabase } from "@openrin/db";
import type { McpService, PluginRuntimeContext } from "@openrin/plugin-kernel/server";
import { attachInternalContext } from "./middleware/internal-context.ts";

export type McpInternalFetch = (request: Request) => Promise<Response>;

export interface McpToolContext {
  origin: string;
  headers: Headers;
  user: UserDTO | null;
  authMode: "cookie" | "bearer" | "pat" | null;
  sessionId: string | null;
  db: RinDatabase;
  rawDb: D1Database;
  internalFetch: McpInternalFetch;
}

export interface McpToolCallResult {
  data: unknown;
  isError?: boolean;
  mutated?: boolean;
  cacheScope?: string;
}

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  mutating: boolean;
  anyPermissions?: readonly Permission[];
  execute: (args: Record<string, unknown>, ctx: McpToolContext) => Promise<McpToolCallResult>;
}

export type McpToolExecutor = McpToolDefinition["execute"];

export const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
export const num = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) ? v : undefined;
export const bool = (v: unknown): boolean | undefined => (typeof v === "boolean" ? v : undefined);

export const normalizeOptionalIsoDate = (v: unknown): string | null => {
  if (v === null || v === undefined) return null;
  const raw = str(v)?.trim();
  if (!raw) return null;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? raw : parsed.toISOString();
};

export const paginationProps = (maxLimit: number, defaultLimit = 20) => ({
  limit: {
    type: "integer",
    minimum: 1,
    maximum: maxLimit,
    default: defaultLimit,
    description: `Page size (1-${maxLimit}, default ${defaultLimit}).`,
  },
  offset: {
    type: "integer",
    minimum: 0,
    default: 0,
    description: "Zero-based item offset for pagination (default 0).",
  },
});

export function canUseMcpTool(
  role: Role,
  tool: { anyPermissions?: readonly Permission[] },
): boolean {
  if (!tool.anyPermissions?.length) {
    return true;
  }
  return tool.anyPermissions.some((perm) => hasPermission(role, perm));
}

export async function callMcpApi(
  ctx: McpToolContext,
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<{ ok: boolean; status: number; data: unknown; cacheScope?: string }> {
  const headers = new Headers();
  for (const key of ["authorization", "cookie", "accept-language", "x-rin-locale"]) {
    const val = ctx.headers.get(key);
    if (val) headers.set(key, val);
  }
  const hasBody = init.body !== undefined;
  if (hasBody) {
    headers.set("Content-Type", "application/json");
  }
  const req = new Request(new URL(path, ctx.origin).toString(), {
    method: init.method ?? "GET",
    headers,
    ...(hasBody ? { body: JSON.stringify(init.body) } : {}),
  });
  attachInternalContext(req, {
    user: ctx.user,
    authMode: ctx.authMode,
    sessionId: ctx.sessionId,
    db: ctx.db,
    rawDb: ctx.rawDb,
  });
  const res = await ctx.internalFetch(req);
  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { text };
    }
  }
  return {
    ok: res.ok,
    status: res.status,
    data,
    cacheScope: res.headers.get("X-Rin-Cache-Scope") ?? undefined,
  };
}

export function toMcpResult(
  res: { ok: boolean; status: number; data: unknown; cacheScope?: string },
  mutating: boolean,
  transform?: (data: unknown) => unknown,
): McpToolCallResult {
  if (!res.ok) {
    return { data: res.data ?? { error: { message: `HTTP ${res.status}` } }, isError: true };
  }
  const data = transform ? transform(res.data) : res.data;
  return { data, mutated: mutating, ...(res.cacheScope ? { cacheScope: res.cacheScope } : {}) };
}

export const mcpQuery = (params: Record<string, string | number | undefined>): string => {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== "") sp.set(k, String(v));
  }
  const qs = sp.toString();
  return qs ? `?${qs}` : "";
};

export const mcpApiExec = (
  mutating: boolean,
  buildReq: (args: Record<string, unknown>) => { path: string; method?: string; body?: unknown },
  transform?: (data: unknown, args: Record<string, unknown>) => unknown,
): McpToolExecutor => {
  return async (args, ctx) => {
    const { path, method, body } = buildReq(args);
    const res = await callMcpApi(ctx, path, { method, body });
    return toMcpResult(res, mutating, transform ? (data) => transform(data, args) : undefined);
  };
};

export function resolveMcpPagination(
  args: Record<string, unknown>,
  opts: { defaultLimit?: number; maxLimit: number },
): { limit: number; offset: number } {
  const defaultLimit = opts.defaultLimit ?? 20;
  const rawLimit =
    typeof args.limit === "number" && Number.isFinite(args.limit)
      ? Math.trunc(args.limit)
      : defaultLimit;
  const rawOffset =
    typeof args.offset === "number" && Number.isFinite(args.offset) ? Math.trunc(args.offset) : 0;

  return {
    limit: Math.min(opts.maxLimit, Math.max(1, rawLimit)),
    offset: Math.max(0, rawOffset),
  };
}

export function toPaginatedPayload<T>(
  items: T[],
  total: number,
  limit: number,
  offset: number,
  extra?: Record<string, unknown>,
): Record<string, unknown> {
  const normalizedTotal = Math.max(0, total);
  const hasMore = offset + items.length < normalizedTotal;
  return {
    ...(extra ?? {}),
    items,
    total: normalizedTotal,
    limit,
    offset,
    hasMore,
    nextOffset: hasMore ? offset + items.length : null,
  };
}

export function registerMcpToolList(
  ctx: PluginRuntimeContext,
  tools: readonly McpToolDefinition[],
): void {
  ctx.inject(["mcp"], (mcpCtx) => {
    const mcp = mcpCtx.require("mcp") as McpService;
    for (const tool of tools) {
      mcpCtx.onDispose(
        mcp.registerTool({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema,
          mutating: tool.mutating,
          anyPermissions: tool.anyPermissions,
          execute: (args, execCtx) =>
            tool.execute(args, {
              ...execCtx,
              db: (execCtx.db ?? execCtx.rawDb) as unknown as McpToolContext["db"],
              rawDb: execCtx.rawDb as unknown as D1Database,
            }),
        }),
      );
    }
  });
}
