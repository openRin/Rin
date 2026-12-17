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

export const COMMENTS_MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: "list_comments",
    description: "List comments for moderation with pagination.",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["pending", "approved", "rejected"] },
        entryId: { type: "integer", description: "Optional entry ID filter." },
        ...paginationProps(100),
      },
    },
    mutating: false,
    anyPermissions: ["comments:moderate"],
    execute: mcpApiExec(
      false,
      (a) => {
        const { limit, offset } = resolveMcpPagination(a, { maxLimit: 100 });
        return {
          path: `/v1/admin/comments${mcpQuery({ status: str(a.status), entryId: num(a.entryId), limit, offset })}`,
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
    name: "create_comment",
    description:
      "Create/import a comment on an entry (useful for migration and sync; bypasses Turnstile).",
    inputSchema: {
      type: "object",
      properties: {
        entryId: { type: "integer" },
        content: { type: "string" },
        parentId: { type: ["integer", "null"] },
        guestName: { type: "string" },
        guestEmail: { type: "string" },
        guestWebsite: { type: "string" },
        status: { type: "string", enum: ["pending", "approved", "rejected"] },
        createdAt: { type: "string", description: "Optional ISO-8601 timestamp for migration" },
      },
      required: ["entryId", "content"],
    },
    mutating: true,
    anyPermissions: ["comments:moderate"],
    execute: mcpApiExec(true, (a) => ({
      path: "/v1/admin/comments",
      method: "POST",
      body: {
        entryId: num(a.entryId) ?? 0,
        content: str(a.content) ?? "",
        ...(a.parentId !== undefined ? { parentId: num(a.parentId) ?? null } : {}),
        ...(str(a.guestName) !== undefined ? { guestName: str(a.guestName) } : {}),
        ...(str(a.guestEmail) !== undefined ? { guestEmail: str(a.guestEmail) } : {}),
        ...(str(a.guestWebsite) !== undefined ? { guestWebsite: str(a.guestWebsite) } : {}),
        ...(str(a.status) !== undefined ? { status: str(a.status) } : {}),
        ...(str(a.createdAt) !== undefined ? { createdAt: str(a.createdAt) } : {}),
      },
    })),
  },
  {
    name: "update_comment",
    description: "Update a comment's content, status, author info, or createdAt timestamp by ID.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "integer" },
        content: { type: "string" },
        status: { type: "string", enum: ["pending", "approved", "rejected"] },
        guestName: { type: "string" },
        guestEmail: { type: "string" },
        guestWebsite: { type: "string" },
        createdAt: { type: "string" },
      },
      required: ["id"],
    },
    mutating: true,
    anyPermissions: ["comments:moderate"],
    execute: mcpApiExec(true, (a) => ({
      path: `/v1/admin/comments/${num(a.id) ?? 0}`,
      method: "PATCH",
      body: {
        ...(str(a.content) !== undefined ? { content: str(a.content) } : {}),
        ...(str(a.status) !== undefined ? { status: str(a.status) } : {}),
        ...(str(a.guestName) !== undefined ? { guestName: str(a.guestName) } : {}),
        ...(str(a.guestEmail) !== undefined ? { guestEmail: str(a.guestEmail) } : {}),
        ...(str(a.guestWebsite) !== undefined ? { guestWebsite: str(a.guestWebsite) } : {}),
        ...(str(a.createdAt) !== undefined ? { createdAt: str(a.createdAt) } : {}),
      },
    })),
  },
  {
    name: "moderate_comment",
    description: "Approve or reject a comment by ID.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "integer" },
        status: { type: "string", enum: ["pending", "approved", "rejected"] },
      },
      required: ["id", "status"],
    },
    mutating: true,
    anyPermissions: ["comments:moderate"],
    execute: mcpApiExec(true, (a) => ({
      path: `/v1/admin/comments/${num(a.id) ?? 0}`,
      method: "PATCH",
      body: { status: str(a.status) ?? "approved" },
    })),
  },
  {
    name: "delete_comment",
    description: "Delete a comment by ID.",
    inputSchema: { type: "object", properties: { id: { type: "integer" } }, required: ["id"] },
    mutating: true,
    anyPermissions: ["comments:moderate"],
    execute: mcpApiExec(true, (a) => ({
      path: `/v1/admin/comments/${num(a.id) ?? 0}`,
      method: "DELETE",
    })),
  },
];
