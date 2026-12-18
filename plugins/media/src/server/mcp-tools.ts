import {
  bool,
  callMcpApi,
  type McpToolDefinition,
  mcpApiExec,
  mcpQuery,
  num,
  paginationProps,
  resolveMcpPagination,
  str,
  toMcpResult,
  toPaginatedPayload,
} from "@openrin/server/mcp-helpers";

function projectMediaItem(
  raw: Record<string, unknown>,
  opts: { includeReferences?: boolean; includeVariants?: boolean },
): Record<string, unknown> {
  const { references, variants, ...rest } = raw;
  const variantCount = Array.isArray(variants) ? variants.length : 0;

  return {
    ...rest,
    ...(opts.includeReferences === true ? { references } : {}),
    ...(opts.includeVariants === true ? { variants } : { variantCount }),
  };
}

export const MEDIA_MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: "list_media",
    description:
      "List uploaded media assets and reference counts with pagination. Detailed references and variants arrays are omitted by default; pass includeReferences/includeVariants to retrieve them.",
    inputSchema: {
      type: "object",
      properties: {
        ...paginationProps(100),
        includeReferences: {
          type: "boolean",
          default: false,
          description:
            "Include full references array per asset (omitted by default; referenceCount is always included).",
        },
        includeVariants: {
          type: "boolean",
          default: false,
          description:
            "Include generated image variants array per asset (omitted by default; variantCount is included).",
        },
      },
    },
    mutating: false,
    anyPermissions: ["media:upload"],
    execute: mcpApiExec(
      false,
      (a) => {
        const { limit, offset } = resolveMcpPagination(a, { maxLimit: 100 });
        return { path: `/v1/admin/media${mcpQuery({ limit, offset })}` };
      },
      (data, a) => {
        const { limit, offset } = resolveMcpPagination(a, { maxLimit: 100 });
        const res = (data ?? {}) as { items?: Array<Record<string, unknown>>; total?: number };
        const rawItems = Array.isArray(res.items) ? res.items : [];
        const items = rawItems.map((item) =>
          projectMediaItem(item, {
            includeReferences: bool(a.includeReferences),
            includeVariants: bool(a.includeVariants),
          }),
        );
        return toPaginatedPayload(items, res.total ?? items.length, limit, offset);
      },
    ),
  },
  {
    name: "upload_media",
    description:
      "Upload an image into the Media Library from a remote sourceUrl or base64 data (dataBase64), returning its hosted url for use in posts or covers.",
    inputSchema: {
      type: "object",
      properties: {
        sourceUrl: {
          type: "string",
          description: "Public http/https image URL to fetch and store",
        },
        dataBase64: { type: "string", description: "Base64-encoded image bytes or data URI" },
        mimeType: { type: "string", description: "Optional MIME type (e.g. image/png)" },
        filename: { type: "string", description: "Optional original filename" },
        width: { type: "integer" },
        height: { type: "integer" },
      },
    },
    mutating: true,
    anyPermissions: ["media:upload"],
    execute: mcpApiExec(true, (a) => ({
      path: "/v1/admin/media/upload",
      method: "POST",
      body: {
        ...(str(a.sourceUrl) !== undefined ? { sourceUrl: str(a.sourceUrl) } : {}),
        ...(str(a.dataBase64) !== undefined ? { dataBase64: str(a.dataBase64) } : {}),
        ...(str(a.mimeType) !== undefined ? { mimeType: str(a.mimeType) } : {}),
        ...(str(a.filename) !== undefined ? { filename: str(a.filename) } : {}),
        ...(num(a.width) !== undefined ? { width: num(a.width) } : {}),
        ...(num(a.height) !== undefined ? { height: num(a.height) } : {}),
      },
    })),
  },
  {
    name: "delete_media",
    description: "Delete one media asset by id, or batch-delete multiple media assets by ids.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "integer" },
        ids: { type: "array", items: { type: "integer" } },
      },
    },
    mutating: true,
    anyPermissions: ["media:upload"],
    async execute(args, ctx) {
      const ids = Array.isArray(args.ids)
        ? args.ids.map((x) => Number(x)).filter((n) => Number.isInteger(n) && n >= 1)
        : [];
      if (ids.length > 0) {
        return toMcpResult(
          await callMcpApi(ctx, "/v1/admin/media/batch", {
            method: "POST",
            body: { ids, action: "delete" },
          }),
          true,
        );
      }
      const id = num(args.id) ?? 0;
      return toMcpResult(
        await callMcpApi(ctx, `/v1/admin/media/${id}`, { method: "DELETE" }),
        true,
      );
    },
  },
  {
    name: "list_unexpected_media",
    description:
      "List storage objects (R2/S3) that exist outside the media_assets and media_variants database index.",
    inputSchema: {
      type: "object",
      properties: {
        prefix: { type: "string", description: "Optional storage key prefix to scan" },
      },
    },
    mutating: false,
    anyPermissions: ["site:manage"],
    execute: mcpApiExec(false, (a) => ({
      path: `/v1/admin/media/unexpected${mcpQuery({ prefix: str(a.prefix) })}`,
    })),
  },
  {
    name: "delete_unexpected_media",
    description:
      "Delete unindexed unexpected storage objects by their storage keys (indexed assets/variants are automatically protected).",
    inputSchema: {
      type: "object",
      properties: {
        keys: { type: "array", items: { type: "string" } },
      },
      required: ["keys"],
    },
    mutating: true,
    anyPermissions: ["site:manage"],
    execute: mcpApiExec(true, (a) => ({
      path: "/v1/admin/media/unexpected/delete",
      method: "POST",
      body: { keys: Array.isArray(a.keys) ? a.keys : [] },
    })),
  },
];
