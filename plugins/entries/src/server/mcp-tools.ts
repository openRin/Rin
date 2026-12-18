import { normalizeLocaleTag } from "@openrin/i18n/routing";
import {
  bool,
  callMcpApi,
  type McpToolDefinition,
  mcpApiExec,
  mcpQuery,
  normalizeOptionalIsoDate,
  num,
  paginationProps,
  resolveMcpPagination,
  str,
  toMcpResult,
  toPaginatedPayload,
} from "@openrin/server/mcp-helpers";

function projectEntryDetail(
  raw: unknown,
  opts: { locale?: string; includeRenderedHtml?: boolean; includeToc?: boolean },
): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return raw;
  }
  const entry = raw as Record<string, unknown>;
  if (!Array.isArray(entry.translations)) {
    return raw;
  }

  const rawTranslations = entry.translations as Array<Record<string, unknown>>;
  const availableLocales = rawTranslations
    .map((tr) => (typeof tr?.locale === "string" ? tr.locale : ""))
    .filter(Boolean);

  const requestedLocaleRaw = opts.locale?.trim();
  const normalizedTarget = requestedLocaleRaw ? normalizeLocaleTag(requestedLocaleRaw) : null;

  const filtered = requestedLocaleRaw
    ? rawTranslations.filter((tr) => {
        const trLocale = typeof tr?.locale === "string" ? tr.locale : "";
        if (!trLocale) return false;
        if (normalizedTarget && normalizeLocaleTag(trLocale) === normalizedTarget) {
          return true;
        }
        return trLocale.toLowerCase() === requestedLocaleRaw.toLowerCase();
      })
    : rawTranslations;

  const translations = filtered.map((tr) => {
    const { renderedHtml, toc, ...rest } = tr;
    return {
      ...rest,
      ...(opts.includeRenderedHtml === true ? { renderedHtml } : {}),
      ...(opts.includeToc === true ? { toc } : {}),
    };
  });

  return {
    ...entry,
    availableLocales,
    translations,
  };
}

export const ENTRIES_MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: "list_entries",
    description:
      "List entries (posts or pages) accessible to the authenticated user with pagination.",
    inputSchema: {
      type: "object",
      properties: {
        type: { type: "string", enum: ["post", "page"] },
        status: { type: "string", enum: ["draft", "published", "archived"] },
        ...paginationProps(100),
      },
    },
    mutating: false,
    anyPermissions: ["entries:manage:own", "entries:manage:any"],
    execute: mcpApiExec(
      false,
      (a) => {
        const { limit, offset } = resolveMcpPagination(a, { maxLimit: 100 });
        return {
          path: `/v1/admin/entries${mcpQuery({ type: str(a.type), status: str(a.status), limit, offset })}`,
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
    name: "get_entry",
    description:
      "Get details and translations for an entry by numeric ID. Heavy fields (renderedHtml, toc) are omitted by default; pass includeRenderedHtml/includeToc or locale to retrieve selectively.",
    inputSchema: {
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
    mutating: false,
    anyPermissions: ["entries:manage:own", "entries:manage:any"],
    execute: mcpApiExec(
      false,
      (a) => ({ path: `/v1/admin/entries/${num(a.id) ?? 0}` }),
      (data, a) =>
        projectEntryDetail(data, {
          locale: str(a.locale),
          includeRenderedHtml: bool(a.includeRenderedHtml),
          includeToc: bool(a.includeToc),
        }),
    ),
  },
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
        password: {
          type: ["string", "null"],
          description: "Optional access password for the entry.",
        },
        passwordHint: {
          type: ["string", "null"],
          description: "Optional password hint shown to readers.",
        },
        publishedAt: {
          type: ["string", "null"],
          description: "Optional ISO 8601 publish timestamp.",
        },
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
          const siteRes = await callMcpApi(ctx, "/v1/site");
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
        ...(args.password !== undefined
          ? { password: args.password === null ? null : (str(args.password) ?? "") }
          : {}),
        ...(args.passwordHint !== undefined
          ? { passwordHint: args.passwordHint === null ? null : (str(args.passwordHint) ?? null) }
          : {}),
        publishedAt: normalizeOptionalIsoDate(args.publishedAt),
        tagSlugs: Array.isArray(args.tagSlugs) ? args.tagSlugs : [],
        translations: translations ?? [],
      };
      return toMcpResult(
        await callMcpApi(ctx, "/v1/admin/entries", { method: "POST", body }),
        true,
      );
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
        password: {
          type: ["string", "null"],
          description: "Optional access password for the entry.",
        },
        passwordHint: {
          type: ["string", "null"],
          description: "Optional password hint shown to readers.",
        },
        publishedAt: {
          type: ["string", "null"],
          description: "Optional ISO 8601 publish timestamp.",
        },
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
      const currentRes = await callMcpApi(ctx, `/v1/admin/entries/${id}?includeRenderedHtml=0`);
      if (!currentRes.ok) return toMcpResult(currentRes, false);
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
        ...(args.password !== undefined
          ? { password: args.password === null ? null : (str(args.password) ?? "") }
          : {}),
        ...(args.passwordHint !== undefined
          ? { passwordHint: args.passwordHint === null ? null : (str(args.passwordHint) ?? null) }
          : {}),
        publishedAt:
          args.publishedAt === undefined
            ? cur.publishedAt
            : normalizeOptionalIsoDate(args.publishedAt),
        tagSlugs: Array.isArray(args.tagSlugs) ? args.tagSlugs : (cur.tagSlugs ?? []),
        translations,
      };
      return toMcpResult(
        await callMcpApi(ctx, `/v1/admin/entries/${id}`, { method: "PUT", body }),
        true,
      );
    },
  },
  {
    name: "delete_entry",
    description: "Delete an entry by numeric ID.",
    inputSchema: { type: "object", properties: { id: { type: "integer" } }, required: ["id"] },
    mutating: true,
    anyPermissions: ["entries:manage:own", "entries:manage:any"],
    execute: mcpApiExec(true, (a) => ({
      path: `/v1/admin/entries/${num(a.id) ?? 0}`,
      method: "DELETE",
    })),
  },
];
