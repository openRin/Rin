import {
  type McpToolDefinition,
  mcpApiExec,
  mcpQuery,
  paginationProps,
  resolveMcpPagination,
  str,
  toPaginatedPayload,
} from "@openrin/server/mcp-helpers";

export const SEARCH_MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: "search_entries",
    description: "Full-text search across published entries with pagination.",
    inputSchema: {
      type: "object",
      properties: {
        q: { type: "string", description: "Search query string" },
        locale: { type: "string", description: "Optional locale (zh-CN, zh-TW, en, ja)" },
        ...paginationProps(50),
      },
      required: ["q"],
    },
    mutating: false,
    execute: mcpApiExec(
      false,
      (a) => {
        const { limit, offset } = resolveMcpPagination(a, { maxLimit: 50 });
        return {
          path: `/v1/search${mcpQuery({ q: str(a.q), locale: str(a.locale), limit, offset })}`,
        };
      },
      (data, a) => {
        const { limit, offset } = resolveMcpPagination(a, { maxLimit: 50 });
        const res = (data ?? {}) as { query?: string; items?: unknown[]; total?: number };
        const items = Array.isArray(res.items) ? res.items : [];
        return toPaginatedPayload(items, res.total ?? items.length, limit, offset, {
          query: res.query ?? str(a.q) ?? "",
        });
      },
    ),
  },
];
