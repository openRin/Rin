import { type McpToolDefinition, mcpApiExec } from "@openrin/server/mcp-helpers";

export const ANALYTICS_MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: "get_analytics_overview",
    description: "Get site-wide PV/UV analytics overview.",
    inputSchema: { type: "object", properties: {} },
    mutating: false,
    anyPermissions: ["site:manage"],
    execute: mcpApiExec(false, () => ({ path: "/v1/admin/analytics/overview" })),
  },
];
