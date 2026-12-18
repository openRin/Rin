import {
  bool,
  type McpToolDefinition,
  mcpApiExec,
  mcpQuery,
  num,
  paginationProps,
  resolveMcpPagination,
  str,
  toPaginatedPayload,
} from "@openrin/server/mcp-helpers";

function projectMomentItem(
  raw: Record<string, unknown>,
  opts: { includeRenderedHtml?: boolean; includeTranslations?: boolean },
): Record<string, unknown> {
  const { renderedHtml, translations, ...rest } = raw;
  const translationsObj =
    translations && typeof translations === "object" && !Array.isArray(translations)
      ? (translations as Record<string, Record<string, unknown>>)
      : {};
  const availableLocales = Object.keys(translationsObj);

  const projected: Record<string, unknown> = {
    ...rest,
    ...(opts.includeRenderedHtml === true ? { renderedHtml } : {}),
  };

  if (opts.includeTranslations === true) {
    const cleanTranslations: Record<string, Record<string, unknown>> = {};
    for (const [locale, value] of Object.entries(translationsObj)) {
      if (!value || typeof value !== "object") continue;
      const { renderedHtml: trHtml, ...trRest } = value;
      cleanTranslations[locale] = {
        ...trRest,
        ...(opts.includeRenderedHtml === true ? { renderedHtml: trHtml } : {}),
      };
    }
    projected.translations = cleanTranslations;
  } else if (availableLocales.length > 0) {
    projected.availableLocales = availableLocales;
  }

  return projected;
}

export const MOMENTS_MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: "list_moments",
    description:
      "List short-form moments with pagination. Heavy fields (renderedHtml, translations) are omitted by default; pass includeRenderedHtml/includeTranslations to retrieve them.",
    inputSchema: {
      type: "object",
      properties: {
        ...paginationProps(50),
        locale: { type: "string", description: "Optional locale to localize contentMd." },
        includeRenderedHtml: {
          type: "boolean",
          default: false,
          description: "Include compiled renderedHtml (omitted by default).",
        },
        includeTranslations: {
          type: "boolean",
          default: false,
          description:
            "Include full translations map (omitted by default; availableLocales is returned).",
        },
      },
    },
    mutating: false,
    execute: mcpApiExec(
      false,
      (a) => {
        const { limit, offset } = resolveMcpPagination(a, { maxLimit: 50 });
        return { path: `/v1/moments${mcpQuery({ limit, offset, locale: str(a.locale) })}` };
      },
      (data, a) => {
        const { limit, offset } = resolveMcpPagination(a, { maxLimit: 50 });
        const res = (data ?? {}) as { items?: Array<Record<string, unknown>>; total?: number };
        const rawItems = Array.isArray(res.items) ? res.items : [];
        const items = rawItems.map((item) =>
          projectMomentItem(item, {
            includeRenderedHtml: bool(a.includeRenderedHtml),
            includeTranslations: bool(a.includeTranslations),
          }),
        );
        return toPaginatedPayload(items, res.total ?? items.length, limit, offset);
      },
    ),
  },
  {
    name: "create_moment",
    description: "Publish a new moment (short note).",
    inputSchema: {
      type: "object",
      properties: { contentMd: { type: "string" } },
      required: ["contentMd"],
    },
    mutating: true,
    anyPermissions: ["moments:manage:own", "moments:manage:any"],
    execute: mcpApiExec(true, (a) => ({
      path: "/v1/moments",
      method: "POST",
      body: { contentMd: str(a.contentMd) ?? "" },
    })),
  },
  {
    name: "update_moment",
    description: "Update an existing moment by ID.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "integer" }, contentMd: { type: "string" } },
      required: ["id", "contentMd"],
    },
    mutating: true,
    anyPermissions: ["moments:manage:own", "moments:manage:any"],
    execute: mcpApiExec(true, (a) => ({
      path: `/v1/moments/${num(a.id) ?? 0}`,
      method: "PATCH",
      body: { contentMd: str(a.contentMd) ?? "" },
    })),
  },
  {
    name: "delete_moment",
    description: "Delete a moment by ID.",
    inputSchema: { type: "object", properties: { id: { type: "integer" } }, required: ["id"] },
    mutating: true,
    anyPermissions: ["moments:manage:own", "moments:manage:any"],
    execute: mcpApiExec(true, (a) => ({
      path: `/v1/moments/${num(a.id) ?? 0}`,
      method: "DELETE",
    })),
  },
];
