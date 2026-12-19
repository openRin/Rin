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

const STATUS_ENUM = { type: "string", enum: ["pending", "approved", "rejected"] } as const;
const COMMENT_STR_FIELDS = ["guestName", "guestEmail", "guestWebsite", "status", "createdAt"];
const UPDATE_STR_FIELDS = ["content", ...COMMENT_STR_FIELDS];

function pickOptionalStrings(
  args: Record<string, unknown>,
  keys: readonly string[],
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of keys) {
    const val = str(args[key]);
    if (val !== undefined) out[key] = val;
  }
  return out;
}

const AUTHOR_SCHEMA = {
  guestName: { type: "string" },
  guestEmail: { type: "string" },
  guestWebsite: { type: "string" },
  status: STATUS_ENUM,
};

export const COMMENTS_MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: "list_comments",
    description: "List comments for moderation with pagination.",
    inputSchema: {
      type: "object",
      properties: {
        status: STATUS_ENUM,
        entryId: { type: "integer", description: "Filter by entry ID." },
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
    description: "Create or import a comment on an entry (bypasses Turnstile).",
    inputSchema: {
      type: "object",
      properties: {
        entryId: { type: "integer" },
        content: { type: "string" },
        parentId: { type: ["integer", "null"] },
        ...AUTHOR_SCHEMA,
        createdAt: { type: "string", description: "Optional ISO-8601 timestamp." },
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
        ...pickOptionalStrings(a, COMMENT_STR_FIELDS),
      },
    })),
  },
  {
    name: "update_comment",
    description: "Update comment content, status, author info, or createdAt.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "integer" },
        content: { type: "string" },
        ...AUTHOR_SCHEMA,
        createdAt: { type: "string" },
      },
      required: ["id"],
    },
    mutating: true,
    anyPermissions: ["comments:moderate"],
    execute: mcpApiExec(true, (a) => ({
      path: `/v1/admin/comments/${num(a.id) ?? 0}`,
      method: "PATCH",
      body: pickOptionalStrings(a, UPDATE_STR_FIELDS),
    })),
  },
  {
    name: "moderate_comment",
    description: "Approve or reject a comment by ID.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "integer" }, status: STATUS_ENUM },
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
