import type { Permission, UserDTO } from "@openrin/contracts";
import type { RinDatabase } from "@openrin/db";
import type { McpService, PluginRuntimeContext } from "@openrin/plugin-kernel/server";
import { attachInternalContext } from "../middleware/internal-context.ts";
import {
  projectEntryDetail,
  projectMediaItem,
  projectMomentItem,
  resolveMcpPagination,
  toPaginatedPayload,
} from "./format.ts";
import {
  CORE_MCP_TOOL_NAMES,
  canUseMcpTool,
  listMcpToolsForRole,
  MCP_TOOL_CATALOG,
  type McpToolCatalogItem,
  PLUGIN_MCP_TOOL_OWNERS,
} from "./tool-catalog.ts";

export {
  CORE_MCP_TOOL_NAMES,
  canUseMcpTool,
  listMcpToolsForRole,
  MCP_TOOL_CATALOG,
  type McpToolCatalogItem,
  PLUGIN_MCP_TOOL_OWNERS,
};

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

type ToolExecutor = McpToolDefinition["execute"];

const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const num = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) ? v : undefined;
const bool = (v: unknown): boolean | undefined => (typeof v === "boolean" ? v : undefined);
const normalizeOptionalIsoDate = (v: unknown): string | null => {
  if (v === null || v === undefined) return null;
  const raw = str(v)?.trim();
  if (!raw) return null;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? raw : parsed.toISOString();
};

async function callApi(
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

function toResult(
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

const query = (params: Record<string, string | number | undefined>): string => {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== "") sp.set(k, String(v));
  }
  const qs = sp.toString();
  return qs ? `?${qs}` : "";
};

const apiExec = (
  mutating: boolean,
  buildReq: (args: Record<string, unknown>) => { path: string; method?: string; body?: unknown },
  transform?: (data: unknown, args: Record<string, unknown>) => unknown,
): ToolExecutor => {
  return async (args, ctx) => {
    const { path, method, body } = buildReq(args);
    const res = await callApi(ctx, path, { method, body });
    return toResult(res, mutating, transform ? (data) => transform(data, args) : undefined);
  };
};

const TOOL_EXECUTORS: Record<string, ToolExecutor> = {
  async get_site_info(_args, ctx) {
    const siteRes = await callApi(ctx, "/v1/site");
    if (!siteRes.ok) return toResult(siteRes, false);
    return {
      data: {
        site: siteRes.data,
        me: { user: ctx.user, authMode: ctx.authMode },
      },
    };
  },
  search_entries: apiExec(
    false,
    (a) => {
      const { limit, offset } = resolveMcpPagination(a, { maxLimit: 50 });
      return {
        path: `/v1/search${query({ q: str(a.q), locale: str(a.locale), limit, offset })}`,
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
  list_entries: apiExec(
    false,
    (a) => {
      const { limit, offset } = resolveMcpPagination(a, { maxLimit: 100 });
      return {
        path: `/v1/admin/entries${query({ type: str(a.type), status: str(a.status), limit, offset })}`,
      };
    },
    (data, a) => {
      const { limit, offset } = resolveMcpPagination(a, { maxLimit: 100 });
      const res = (data ?? {}) as { items?: unknown[]; total?: number };
      const items = Array.isArray(res.items) ? res.items : [];
      return toPaginatedPayload(items, res.total ?? items.length, limit, offset);
    },
  ),
  get_entry: apiExec(
    false,
    (a) => ({ path: `/v1/admin/entries/${num(a.id) ?? 0}` }),
    (data, a) =>
      projectEntryDetail(data, {
        locale: str(a.locale),
        includeRenderedHtml: bool(a.includeRenderedHtml),
        includeToc: bool(a.includeToc),
      }),
  ),
  async create_entry(args, ctx) {
    let translations = Array.isArray(args.translations) ? args.translations : undefined;
    if (!translations && str(args.title)) {
      let locale = str(args.locale);
      if (!locale) {
        const siteRes = await callApi(ctx, "/v1/site");
        const siteData = siteRes.data as { site?: { i18n?: { defaultLocale?: string } } } | null;
        locale = siteData?.site?.i18n?.defaultLocale ?? "zh-CN";
      }
      translations = [
        {
          locale,
          title: str(args.title)!,
          summary: str(args.summary) ?? "",
          contentMd: str(args.contentMd) ?? "",
        },
      ];
    }
    const body = {
      slug: str(args.slug) ?? "",
      type: str(args.type) ?? "post",
      status: str(args.status) ?? "draft",
      pinned: bool(args.pinned) ?? false,
      listed: bool(args.listed) ?? true,
      coverImage: args.coverImage === null ? null : (str(args.coverImage) ?? null),
      publishedAt: normalizeOptionalIsoDate(args.publishedAt),
      tagSlugs: Array.isArray(args.tagSlugs) ? args.tagSlugs : [],
      translations: translations ?? [],
    };
    return toResult(await callApi(ctx, "/v1/admin/entries", { method: "POST", body }), true);
  },
  async update_entry(args, ctx) {
    const id = num(args.id) ?? 0;
    const currentRes = await callApi(ctx, `/v1/admin/entries/${id}?includeRenderedHtml=0`);
    if (!currentRes.ok) return toResult(currentRes, false);
    const cur = currentRes.data as {
      slug: string;
      type: string;
      status: string;
      pinned: boolean;
      listed: boolean;
      coverImage: string | null;
      publishedAt: string | null;
      tagSlugs?: string[];
      translations: Array<Record<string, unknown> & { locale: string }>;
    };
    const translations = Array.isArray(args.translations)
      ? args.translations
      : [...cur.translations];
    if (
      !Array.isArray(args.translations) &&
      (str(args.title) || str(args.contentMd) !== undefined || str(args.summary) !== undefined)
    ) {
      const targetLocale = str(args.locale) ?? cur.translations[0]?.locale ?? "zh-CN";
      const idx = translations.findIndex((t) => t.locale === targetLocale);
      const base =
        idx >= 0
          ? translations[idx]!
          : { locale: targetLocale, title: "", summary: "", contentMd: "" };
      const merged = {
        ...base,
        ...(str(args.title) !== undefined ? { title: str(args.title) } : {}),
        ...(str(args.summary) !== undefined ? { summary: str(args.summary) } : {}),
        ...(str(args.contentMd) !== undefined ? { contentMd: str(args.contentMd) } : {}),
      };
      if (idx >= 0) translations[idx] = merged;
      else translations.push(merged);
    }
    const body = {
      slug: str(args.slug) ?? cur.slug,
      type: str(args.type) ?? cur.type,
      status: str(args.status) ?? cur.status,
      pinned: bool(args.pinned) ?? cur.pinned,
      listed: bool(args.listed) ?? cur.listed,
      coverImage:
        args.coverImage === undefined ? cur.coverImage : (args.coverImage as string | null),
      publishedAt:
        args.publishedAt === undefined
          ? cur.publishedAt
          : normalizeOptionalIsoDate(args.publishedAt),
      tagSlugs: Array.isArray(args.tagSlugs) ? args.tagSlugs : (cur.tagSlugs ?? []),
      translations,
    };
    return toResult(await callApi(ctx, `/v1/admin/entries/${id}`, { method: "PUT", body }), true);
  },
  delete_entry: apiExec(true, (a) => ({
    path: `/v1/admin/entries/${num(a.id) ?? 0}`,
    method: "DELETE",
  })),
  list_moments: apiExec(
    false,
    (a) => {
      const { limit, offset } = resolveMcpPagination(a, { maxLimit: 50 });
      return { path: `/v1/moments${query({ limit, offset, locale: str(a.locale) })}` };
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
  create_moment: apiExec(true, (a) => ({
    path: "/v1/moments",
    method: "POST",
    body: { contentMd: str(a.contentMd) ?? "" },
  })),
  update_moment: apiExec(true, (a) => ({
    path: `/v1/moments/${num(a.id) ?? 0}`,
    method: "PATCH",
    body: { contentMd: str(a.contentMd) ?? "" },
  })),
  delete_moment: apiExec(true, (a) => ({
    path: `/v1/moments/${num(a.id) ?? 0}`,
    method: "DELETE",
  })),
  list_comments: apiExec(
    false,
    (a) => {
      const { limit, offset } = resolveMcpPagination(a, { maxLimit: 100 });
      return {
        path: `/v1/admin/comments${query({ status: str(a.status), entryId: num(a.entryId), limit, offset })}`,
      };
    },
    (data, a) => {
      const { limit, offset } = resolveMcpPagination(a, { maxLimit: 100 });
      const res = (data ?? {}) as { items?: unknown[]; total?: number };
      const items = Array.isArray(res.items) ? res.items : [];
      return toPaginatedPayload(items, res.total ?? items.length, limit, offset);
    },
  ),
  create_comment: apiExec(true, (a) => ({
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
  update_comment: apiExec(true, (a) => ({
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
  moderate_comment: apiExec(true, (a) => ({
    path: `/v1/admin/comments/${num(a.id) ?? 0}`,
    method: "PATCH",
    body: { status: str(a.status) ?? "approved" },
  })),
  delete_comment: apiExec(true, (a) => ({
    path: `/v1/admin/comments/${num(a.id) ?? 0}`,
    method: "DELETE",
  })),
  list_friends: apiExec(
    false,
    (a) => {
      const { limit, offset } = resolveMcpPagination(a, { maxLimit: 100 });
      return {
        path: `/v1/admin/friends${query({ status: str(a.status), limit, offset })}`,
      };
    },
    (data, a) => {
      const { limit, offset } = resolveMcpPagination(a, { maxLimit: 100 });
      const res = (data ?? {}) as { items?: unknown[]; total?: number };
      const items = Array.isArray(res.items) ? res.items : [];
      return toPaginatedPayload(items, res.total ?? items.length, limit, offset);
    },
  ),
  create_friend: apiExec(true, (a) => ({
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
  update_friend: apiExec(true, (a) => ({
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
  delete_friend: apiExec(true, (a) => ({
    path: `/v1/admin/friends/${num(a.id) ?? 0}`,
    method: "DELETE",
  })),
  list_media: apiExec(
    false,
    (a) => {
      const { limit, offset } = resolveMcpPagination(a, { maxLimit: 100 });
      return { path: `/v1/admin/media${query({ limit, offset })}` };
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
  upload_media: apiExec(true, (a) => ({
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
  async delete_media(args, ctx) {
    const ids = Array.isArray(args.ids)
      ? args.ids.map((x) => Number(x)).filter((n) => Number.isInteger(n) && n >= 1)
      : [];
    if (ids.length > 0) {
      return toResult(
        await callApi(ctx, "/v1/admin/media/batch", {
          method: "POST",
          body: { ids, action: "delete" },
        }),
        true,
      );
    }
    const id = num(args.id) ?? 0;
    return toResult(await callApi(ctx, `/v1/admin/media/${id}`, { method: "DELETE" }), true);
  },
  list_unexpected_media: apiExec(false, (a) => ({
    path: `/v1/admin/media/unexpected${query({ prefix: str(a.prefix) })}`,
  })),
  delete_unexpected_media: apiExec(true, (a) => ({
    path: "/v1/admin/media/unexpected/delete",
    method: "POST",
    body: { keys: Array.isArray(a.keys) ? a.keys : [] },
  })),
  get_analytics_overview: apiExec(false, () => ({ path: "/v1/admin/analytics/overview" })),
};

const MCP_TOOLS: readonly McpToolDefinition[] = MCP_TOOL_CATALOG.map((item) => ({
  name: item.name,
  description: item.description,
  inputSchema: item.inputSchema,
  mutating: item.mutating,
  ...(item.anyPermissions ? { anyPermissions: item.anyPermissions } : {}),
  execute: TOOL_EXECUTORS[item.name]!,
}));

export const CORE_MCP_TOOLS: readonly McpToolDefinition[] = MCP_TOOLS.filter((t) =>
  CORE_MCP_TOOL_NAMES.has(t.name),
);

export function getPluginMcpTools(pluginId: string): McpToolDefinition[] {
  return MCP_TOOLS.filter((t) => PLUGIN_MCP_TOOL_OWNERS[t.name] === pluginId);
}

export function registerPluginMcpTools(ctx: PluginRuntimeContext, pluginId: string): void {
  ctx.inject(["mcp"], (mcpCtx) => {
    const mcp = mcpCtx.require("mcp") as McpService;
    for (const tool of getPluginMcpTools(pluginId)) {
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

export async function executeMcpTool(
  name: string,
  args: Record<string, unknown>,
  ctx: McpToolContext,
): Promise<McpToolCallResult | null> {
  const tool = MCP_TOOLS.find((item) => item.name === name);
  if (!tool) {
    return null;
  }
  return tool.execute(args, ctx);
}
