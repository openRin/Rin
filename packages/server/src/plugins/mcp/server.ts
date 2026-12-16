import {
  defineServerPlugin,
  type McpApiToolSpec,
  type McpService,
  type McpToolDefinition,
  type McpToolExecutionContext,
  type McpToolResult,
} from "@openrin/plugin-kernel/server";
import { CORE_MCP_TOOLS, canUseMcpTool, type McpToolContext } from "../../mcp/tools.ts";
import { attachInternalContext } from "../../middleware/internal-context.ts";
import type { McpAppDispatch } from "../../routes/mcp.ts";

export function createMcpServerPlugin(dispatch: McpAppDispatch) {
  return defineServerPlugin({
    id: "mcp",
    name: "MCP Server",
    description: "Model Context Protocol endpoint and extensible plugin tool registry",
    defaultEnabled: true,
    inject: ["router"],
    apply(ctx) {
      const registry = new Map<string, McpToolDefinition>();

      const mcpService: McpService = {
        registerTool(def) {
          registry.set(def.name, def);
          return () => {
            if (registry.get(def.name) === def) {
              registry.delete(def.name);
            }
          };
        },

        registerApiTool(spec: McpApiToolSpec) {
          const def: McpToolDefinition = {
            name: spec.name,
            description: spec.description,
            inputSchema: spec.inputSchema,
            mutating: spec.mutating ?? spec.method !== "GET",
            anyPermissions: spec.anyPermissions,
            async execute(args, toolCtx) {
              const targetPath = typeof spec.path === "function" ? spec.path(args) : spec.path;
              const body = spec.buildBody
                ? spec.buildBody(args)
                : spec.method === "GET"
                  ? undefined
                  : args;
              const headers = new Headers();
              for (const key of ["authorization", "cookie", "accept-language", "x-rin-locale"]) {
                const val = toolCtx.headers.get(key);
                if (val) headers.set(key, val);
              }
              if (body !== undefined) {
                headers.set("Content-Type", "application/json");
              }
              const url = new URL(
                targetPath.startsWith("/") ? targetPath : `/${targetPath}`,
                toolCtx.origin,
              );
              const req = new Request(url.toString(), {
                method: spec.method,
                headers,
                ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
              });
              attachInternalContext(req, {
                user: toolCtx.user,
                authMode: toolCtx.authMode,
                sessionId: toolCtx.sessionId,
                db: toolCtx.rawDb as unknown as D1Database,
                rawDb: toolCtx.rawDb as unknown as D1Database,
              });
              const res = await toolCtx.internalFetch(req);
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
                data,
                isError: !res.ok,
                mutated: Boolean((spec.mutating ?? spec.method !== "GET") && res.ok),
              };
            },
          };
          return this.registerTool(def);
        },

        listTools(role) {
          const out: McpToolDefinition[] = [];
          for (const tool of registry.values()) {
            if (canUseMcpTool(role, tool)) {
              out.push(tool);
            }
          }
          return out;
        },

        async executeTool(
          name: string,
          args: Record<string, unknown>,
          execCtx: McpToolExecutionContext,
        ): Promise<McpToolResult> {
          const tool = registry.get(name);
          if (!tool) {
            return { data: { error: `Unknown tool: ${name}` }, isError: true };
          }
          return tool.execute(args, execCtx);
        },
      };

      for (const coreTool of CORE_MCP_TOOLS) {
        mcpService.registerTool({
          name: coreTool.name,
          description: coreTool.description,
          inputSchema: coreTool.inputSchema,
          mutating: coreTool.mutating,
          anyPermissions: coreTool.anyPermissions,
          execute: (args, execCtx) =>
            coreTool.execute(args, {
              ...execCtx,
              db: execCtx.rawDb as unknown as McpToolContext["db"],
              rawDb: execCtx.rawDb as unknown as D1Database,
            }),
        });
      }

      ctx.provide("mcp", mcpService);
      const router = ctx.require("router");
      ctx.onDispose(
        router.lazy("/mcp", () =>
          import("../../routes/mcp.ts").then((m) => m.createMcpRoutes(dispatch, mcpService)),
        ),
      );
    },
  });
}
