import { callMcpApi, type McpToolDefinition, toMcpResult } from "@openrin/server/mcp-helpers";

export const CORE_MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: "get_site_info",
    description: "Get site settings, enabled modules/locales, and the authenticated token owner.",
    inputSchema: { type: "object", properties: {} },
    mutating: false,
    async execute(_args, ctx) {
      const siteRes = await callMcpApi(ctx, "/v1/site");
      if (!siteRes.ok) return toMcpResult(siteRes, false);
      return {
        data: {
          site: siteRes.data,
          me: { user: ctx.user, authMode: ctx.authMode },
        },
      };
    },
  },
];
