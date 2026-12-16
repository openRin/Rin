import type { Permission, Role, UserDTO } from "@openrin/contracts";
import { hasPermission } from "@openrin/core";
import type { RinDatabase } from "@openrin/db";
import { attachInternalContext } from "../middleware/internal-context.ts";
import {
  projectEntryDetail,
  projectMediaItem,
  projectMomentItem,
  resolveMcpPagination,
  toPaginatedPayload,
} from "./format.ts";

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
}

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  mutating: boolean;
  anyPermissions?: readonly Permission[];
  execute: (args: Record<string, unknown>, ctx: McpToolContext) => Promise<McpToolCallResult>;
}

const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const num = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) ? v : undefined;
const bool = (v: unknown): boolean | undefined => (typeof v === "boolean" ? v : undefined);

async function callApi(
  ctx: McpToolContext,
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<{ ok: boolean; status: number; data: unknown }> {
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
  return { ok: res.ok, status: res.status, data };
}

function toResult(
  res: { ok: boolean; status: number; data: unknown },
  mutating: boolean,
  transform?: (data: unknown) => unknown,
): McpToolCallResult {
  if (!res.ok) {
    return { data: res.data ?? { error: { message: `HTTP ${res.status}` } }, isError: true };
  }
  const data = transform ? transform(res.data) : res.data;
  return { data, mutated: mutating };
}

const query = (params: Record<string, string | number | undefined>): string => {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== "") sp.set(k, String(v));
  }
  const qs = sp.toString();
  return qs ? `?${qs}` : "";
};

const paginationProps = (maxLimit: number, defaultLimit = 20) => ({
  limit: {
    type: "integer",
    minimum: 1,
    maximum: maxLimit,
    default: defaultLimit,
    description: `Page size (1-${maxLimit}, default ${defaultLimit}).`,
  },
  offset: {
    type: "integer",
    minimum: 0,
    default: 0,
    description: "Zero-based item offset for pagination (default 0).",
  },
});

const apiTool = (
  name: string,
  description: string,
  inputSchema: Record<string, unknown>,
  mutating: boolean,
  anyPermissions: readonly Permission[] | undefined,
  buildReq: (args: Record<string, unknown>) => { path: string; method?: string; body?: unknown },
  transform?: (data: unknown, args: Record<string, unknown>) => unknown,
): McpToolDefinition => ({
  name,
  description,
  inputSchema,
  mutating,
  anyPermissions,
  async execute(args, ctx) {
    const { path, method, body } = buildReq(args);
    const res = await callApi(ctx, path, { method, body });
    return toResult(res, mutating, transform ? (data) => transform(data, args) : undefined);
  },
});

const MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: "get_site_info",
    description: "Get site settings, enabled modules/locales, and the authenticated token owner.",
    inputSchema: { type: "object", properties: {} },
    mutating: false,
    async execute(_args, ctx) {
      const siteRes = await callApi(ctx, "/v1/site");
      if (!siteRes.ok) return toResult(siteRes, false);
      return {
        data: {
          site: siteRes.data,
          me: { user: ctx.user, authMode: ctx.authMode },
        },
      };
    },
  },
  apiTool(
    "search_entries",
    "Full-text search across published entries with pagination.",
    {
      type: "object",
      properties: {
        q: { type: "string", description: "Search query string" },
        locale: { type: "string", description: "Optional locale (zh-CN, zh-TW, en, ja)" },
        ...paginationProps(50),
      },
      required: ["q"],
    },
    false,
    undefined,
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
  apiTool(
    "list_entries",
    "List entries (posts or pages) accessible to the authenticated user with pagination.",
    {
      type: "object",
      properties: {
        type: { type: "string", enum: ["post", "page"] },
        status: { type: "string", enum: ["draft", "published", "archived"] },
        ...paginationProps(100),
      },
    },
    false,
    ["entries:manage:own", "entries:manage:any"],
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
  apiTool(
    "get_entry",
    "Get details and translations for an entry by numeric ID. Heavy fields (renderedHtml, toc) are omitted by default; pass includeRenderedHtml/includeToc or locale to retrieve selectively.",
    {
      type: "object",
      properties: {
        id: { type: "integer" },
        locale: {
          type: "string",
          description:
            "Optional locale filter to return only one translation (availableLocales is always included).",
        },
        includeRenderedHtml: {
          type: "boolean",
          default: false,
          description: "Include compiled renderedHtml per translation (omitted by default).",
        },
        includeToc: {
          type: "boolean",
          default: false,
          description: "Include parsed TOC headings per translation (omitted by default).",
        },
      },
      required: ["id"],
    },
    false,
    ["entries:manage:own", "entries:manage:any"],
    (a) => ({ path: `/v1/admin/entries/${num(a.id) ?? 0}` }),
    (data, a) =>
      projectEntryDetail(data, {
        locale: str(a.locale),
        includeRenderedHtml: bool(a.includeRenderedHtml),
        includeToc: bool(a.includeToc),
      }),
  ),
  {
    name: "create_entry",
    description:
      "Create a new blog post or page. Provide either a translations array or shorthand title + contentMd (uses site defaultLocale when locale is omitted). To embed reliable hosted images or a coverImage, call upload_media first and use its returned url.",
    inputSchema: {
      type: "object",
      properties: {
        slug: {
          type: "string",
          description: "Optional custom URL slug; leave empty to default to the numeric entry ID.",
        },
        type: { type: "string", enum: ["post", "page"] },
        status: { type: "string", enum: ["draft", "published", "archived"] },
        pinned: { type: "boolean" },
        listed: { type: "boolean" },
        coverImage: { type: ["string", "null"] },
        tagSlugs: { type: "array", items: { type: "string" } },
        locale: { type: "string" },
        title: { type: "string" },
        summary: { type: "string" },
        contentMd: { type: "string" },
        translations: { type: "array", items: { type: "object" } },
      },
    },
    mutating: true,
    anyPermissions: ["entries:manage:own", "entries:manage:any"],
    async execute(args, ctx) {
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
        tagSlugs: Array.isArray(args.tagSlugs) ? args.tagSlugs : [],
        translations: translations ?? [],
      };
      return toResult(await callApi(ctx, "/v1/admin/entries", { method: "POST", body }), true);
    },
  },
  {
    name: "update_entry",
    description:
      "Update an existing entry by ID. Fetches current entry state and merges provided fields. To embed reliable hosted images or a coverImage, call upload_media first and use its returned url.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "integer" },
        slug: { type: "string" },
        type: { type: "string", enum: ["post", "page"] },
        status: { type: "string", enum: ["draft", "published", "archived"] },
        pinned: { type: "boolean" },
        listed: { type: "boolean" },
        coverImage: { type: ["string", "null"] },
        tagSlugs: { type: "array", items: { type: "string" } },
        locale: { type: "string" },
        title: { type: "string" },
        summary: { type: "string" },
        contentMd: { type: "string" },
        translations: { type: "array", items: { type: "object" } },
      },
      required: ["id"],
    },
    mutating: true,
    anyPermissions: ["entries:manage:own", "entries:manage:any"],
    async execute(args, ctx) {
      const id = num(args.id) ?? 0;
      const currentRes = await callApi(ctx, `/v1/admin/entries/${id}`);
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
        publishedAt: cur.publishedAt,
        tagSlugs: Array.isArray(args.tagSlugs) ? args.tagSlugs : (cur.tagSlugs ?? []),
        translations,
      };
      return toResult(await callApi(ctx, `/v1/admin/entries/${id}`, { method: "PUT", body }), true);
    },
  },
  apiTool(
    "delete_entry",
    "Delete an entry by numeric ID.",
    { type: "object", properties: { id: { type: "integer" } }, required: ["id"] },
    true,
    ["entries:manage:own", "entries:manage:any"],
    (a) => ({ path: `/v1/admin/entries/${num(a.id) ?? 0}`, method: "DELETE" }),
  ),
  apiTool(
    "list_moments",
    "List short-form moments with pagination. Heavy fields (renderedHtml, translations) are omitted by default; pass includeRenderedHtml/includeTranslations to retrieve them.",
    {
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
    false,
    undefined,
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
  apiTool(
    "create_moment",
    "Publish a new moment (short note).",
    {
      type: "object",
      properties: { contentMd: { type: "string" } },
      required: ["contentMd"],
    },
    true,
    ["moments:manage:own", "moments:manage:any"],
    (a) => ({ path: "/v1/moments", method: "POST", body: { contentMd: str(a.contentMd) ?? "" } }),
  ),
  apiTool(
    "update_moment",
    "Update an existing moment by ID.",
    {
      type: "object",
      properties: { id: { type: "integer" }, contentMd: { type: "string" } },
      required: ["id", "contentMd"],
    },
    true,
    ["moments:manage:own", "moments:manage:any"],
    (a) => ({
      path: `/v1/moments/${num(a.id) ?? 0}`,
      method: "PATCH",
      body: { contentMd: str(a.contentMd) ?? "" },
    }),
  ),
  apiTool(
    "delete_moment",
    "Delete a moment by ID.",
    { type: "object", properties: { id: { type: "integer" } }, required: ["id"] },
    true,
    ["moments:manage:own", "moments:manage:any"],
    (a) => ({ path: `/v1/moments/${num(a.id) ?? 0}`, method: "DELETE" }),
  ),
  apiTool(
    "list_comments",
    "List comments for moderation with pagination.",
    {
      type: "object",
      properties: {
        status: { type: "string", enum: ["pending", "approved", "rejected"] },
        entryId: { type: "integer", description: "Optional entry ID filter." },
        ...paginationProps(100),
      },
    },
    false,
    ["comments:moderate"],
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
  apiTool(
    "create_comment",
    "Create/import a comment on an entry (useful for migration and sync; bypasses Turnstile).",
    {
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
    true,
    ["comments:moderate"],
    (a) => ({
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
    }),
  ),
  apiTool(
    "update_comment",
    "Update a comment's content, status, author info, or createdAt timestamp by ID.",
    {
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
    true,
    ["comments:moderate"],
    (a) => ({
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
    }),
  ),
  apiTool(
    "moderate_comment",
    "Approve or reject a comment by ID.",
    {
      type: "object",
      properties: {
        id: { type: "integer" },
        status: { type: "string", enum: ["pending", "approved", "rejected"] },
      },
      required: ["id", "status"],
    },
    true,
    ["comments:moderate"],
    (a) => ({
      path: `/v1/admin/comments/${num(a.id) ?? 0}`,
      method: "PATCH",
      body: { status: str(a.status) ?? "approved" },
    }),
  ),
  apiTool(
    "delete_comment",
    "Delete a comment by ID.",
    { type: "object", properties: { id: { type: "integer" } }, required: ["id"] },
    true,
    ["comments:moderate"],
    (a) => ({ path: `/v1/admin/comments/${num(a.id) ?? 0}`, method: "DELETE" }),
  ),
  apiTool(
    "list_friends",
    "List friend links with optional status filter and pagination.",
    {
      type: "object",
      properties: {
        status: { type: "string", enum: ["pending", "approved", "rejected"] },
        ...paginationProps(100),
      },
    },
    false,
    ["friends:manage"],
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
  apiTool(
    "create_friend",
    "Create a new friend link.",
    {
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
    true,
    ["friends:manage"],
    (a) => ({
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
    }),
  ),
  apiTool(
    "update_friend",
    "Update a friend link by ID.",
    {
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
    true,
    ["friends:manage"],
    (a) => ({
      path: `/v1/admin/friends/${num(a.id) ?? 0}`,
      method: "PATCH",
      body: {
        ...(str(a.name) !== undefined ? { name: str(a.name) } : {}),
        ...(str(a.siteUrl) !== undefined ? { siteUrl: str(a.siteUrl) } : {}),
        ...(str(a.avatarUrl) !== undefined ? { avatarUrl: str(a.avatarUrl) } : {}),
        ...(str(a.description) !== undefined ? { description: str(a.description) } : {}),
        ...(str(a.status) !== undefined ? { status: str(a.status) } : {}),
      },
    }),
  ),
  apiTool(
    "delete_friend",
    "Delete a friend link by ID.",
    { type: "object", properties: { id: { type: "integer" } }, required: ["id"] },
    true,
    ["friends:manage"],
    (a) => ({ path: `/v1/admin/friends/${num(a.id) ?? 0}`, method: "DELETE" }),
  ),
  apiTool(
    "list_media",
    "List uploaded media assets and reference counts with pagination. Detailed references and variants arrays are omitted by default; pass includeReferences/includeVariants to retrieve them.",
    {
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
    false,
    ["media:upload"],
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
  apiTool(
    "upload_media",
    "Upload an image into the Media Library from a remote sourceUrl or base64 data (dataBase64), returning its hosted url for use in posts or covers.",
    {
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
    true,
    ["media:upload"],
    (a) => ({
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
    }),
  ),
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
  },
  apiTool(
    "list_unexpected_media",
    "List storage objects (R2/S3) that exist outside the media_assets and media_variants database index.",
    {
      type: "object",
      properties: {
        prefix: { type: "string", description: "Optional storage key prefix to scan" },
      },
    },
    false,
    ["site:manage"],
    (a) => ({
      path: `/v1/admin/media/unexpected${query({ prefix: str(a.prefix) })}`,
    }),
  ),
  apiTool(
    "delete_unexpected_media",
    "Delete unindexed unexpected storage objects by their storage keys (indexed assets/variants are automatically protected).",
    {
      type: "object",
      properties: {
        keys: { type: "array", items: { type: "string" } },
      },
      required: ["keys"],
    },
    true,
    ["site:manage"],
    (a) => ({
      path: "/v1/admin/media/unexpected/delete",
      method: "POST",
      body: { keys: Array.isArray(a.keys) ? a.keys : [] },
    }),
  ),
  apiTool(
    "get_analytics_overview",
    "Get site-wide PV/UV analytics overview.",
    { type: "object", properties: {} },
    false,
    ["site:manage"],
    () => ({ path: "/v1/admin/analytics/overview" }),
  ),
];

export const CORE_MCP_TOOL_NAMES = new Set([
  "get_site_info",
  "list_entries",
  "get_entry",
  "create_entry",
  "update_entry",
  "delete_entry",
  "list_media",
  "upload_media",
  "delete_media",
  "list_unexpected_media",
  "delete_unexpected_media",
]);

export const PLUGIN_MCP_TOOL_OWNERS: Record<string, string> = {
  search_entries: "search",
  list_moments: "moments",
  create_moment: "moments",
  update_moment: "moments",
  delete_moment: "moments",
  list_comments: "comments",
  create_comment: "comments",
  update_comment: "comments",
  moderate_comment: "comments",
  delete_comment: "comments",
  list_friends: "friends",
  create_friend: "friends",
  update_friend: "friends",
  delete_friend: "friends",
  get_analytics_overview: "analytics",
};

export const CORE_MCP_TOOLS: readonly McpToolDefinition[] = MCP_TOOLS.filter((t) =>
  CORE_MCP_TOOL_NAMES.has(t.name),
);

export function getPluginMcpTools(pluginId: string): McpToolDefinition[] {
  return MCP_TOOLS.filter((t) => PLUGIN_MCP_TOOL_OWNERS[t.name] === pluginId);
}

export function canUseMcpTool(
  role: Role,
  tool: { anyPermissions?: readonly Permission[] },
): boolean {
  if (!tool.anyPermissions?.length) {
    return true;
  }
  return tool.anyPermissions.some((perm) => hasPermission(role, perm));
}

export function listMcpToolsForRole(role: Role) {
  return MCP_TOOLS.filter((tool) => canUseMcpTool(role, tool)).map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
  }));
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
