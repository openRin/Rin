import {
  type McpToolDefinition,
  mcpApiExec,
  mcpQuery,
  num,
  paginationProps,
  resolveMcpPagination,
  str,
  toPaginatedPayload,
} from "@openrin/server/mcp-helpers";

export const FRIENDS_MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: "list_friends",
    description: "List friend links with optional status filter and pagination.",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["pending", "approved", "rejected"] },
        ...paginationProps(100),
      },
    },
    mutating: false,
    anyPermissions: ["friends:manage"],
    execute: mcpApiExec(
      false,
      (a) => {
        const { limit, offset } = resolveMcpPagination(a, { maxLimit: 100 });
        return {
          path: `/v1/admin/friends${mcpQuery({ status: str(a.status), limit, offset })}`,
        };
      },
      (data, a) => {
        const { limit, offset } = resolveMcpPagination(a, { maxLimit: 100 });
        const res = (data ?? {}) as { items?: unknown[]; total?: number };
        const items = Array.isArray(res.items) ? res.items : [];
        return toPaginatedPayload(items, res.total ?? items.length, limit, offset);
      },
    ),
  },
  {
    name: "create_friend",
    description: "Create a new friend link.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        siteUrl: { type: "string" },
        avatarUrl: { type: "string" },
        description: { type: "string" },
        status: { type: "string", enum: ["pending", "approved", "rejected"] },
      },
      required: ["name", "siteUrl", "avatarUrl"],
    },
    mutating: true,
    anyPermissions: ["friends:manage"],
    execute: mcpApiExec(true, (a) => ({
      path: "/v1/admin/friends",
      method: "POST",
      body: {
        name: str(a.name) ?? "",
        siteUrl: str(a.siteUrl) ?? "",
        avatarUrl: str(a.avatarUrl) ?? "",
        description: str(a.description) ?? "",
        status: str(a.status) ?? "approved",
        sortOrder: 0,
      },
    })),
  },
  {
    name: "update_friend",
    description: "Update a friend link by ID.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "integer" },
        name: { type: "string" },
        siteUrl: { type: "string" },
        avatarUrl: { type: "string" },
        description: { type: "string" },
        status: { type: "string", enum: ["pending", "approved", "rejected"] },
      },
      required: ["id"],
    },
    mutating: true,
    anyPermissions: ["friends:manage"],
    execute: mcpApiExec(true, (a) => ({
      path: `/v1/admin/friends/${num(a.id) ?? 0}`,
      method: "PATCH",
      body: {
        ...(str(a.name) !== undefined ? { name: str(a.name) } : {}),
        ...(str(a.siteUrl) !== undefined ? { siteUrl: str(a.siteUrl) } : {}),
        ...(str(a.avatarUrl) !== undefined ? { avatarUrl: str(a.avatarUrl) } : {}),
        ...(str(a.description) !== undefined ? { description: str(a.description) } : {}),
        ...(str(a.status) !== undefined ? { status: str(a.status) } : {}),
      },
    })),
  },
  {
    name: "delete_friend",
    description: "Delete a friend link by ID.",
    inputSchema: { type: "object", properties: { id: { type: "integer" } }, required: ["id"] },
    mutating: true,
    anyPermissions: ["friends:manage"],
    execute: mcpApiExec(true, (a) => ({
      path: `/v1/admin/friends/${num(a.id) ?? 0}`,
      method: "DELETE",
    })),
  },
];
