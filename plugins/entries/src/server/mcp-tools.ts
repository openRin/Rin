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

const ENTRY_PERMISSIONS = ["entries:manage:own", "entries:manage:any"] as const;
const IMAGE_UPLOAD_HINT =
  "To embed reliable hosted images or a coverImage, call upload_media first and use its returned url.";
const LIVE_WIDGET_HINT =
  'For interactive visualizers/diagrams, use ```html live title="..." height="320" (runs in a sandbox="allow-scripts" opaque-origin iframe with auto-height). Keep background transparent and style seamlessly using host CSS vars (--rin-bg, --rin-surface, --rin-surface-muted, --rin-border, --rin-text, --rin-text-muted, --rin-accent, --rin-font-sans, --rin-font-mono) plus window.rin ({ theme, onThemeChange(cb), resize() }), responsive on narrow screens.';

const ENTRY_WRITE_PROPS = {
  slug: { type: "string" },
  type: { type: "string", enum: ["post", "page"] },
  status: { type: "string", enum: ["draft", "published", "archived"] },
  pinned: { type: "boolean" },
  listed: { type: "boolean" },
  allowRawHtml: {
    type: "boolean",
    description:
      "Admin-only: render raw unsanitized HTML/CSS/JS on public pages (XSS risk; disabled by default).",
  },
  coverImage: { type: ["string", "null"] },
  password: { type: ["string", "null"], description: "Optional access password for the entry." },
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
} as const;

function projectEntryDetail(
  raw: unknown,
  opts: { locale?: string; includeRenderedHtml?: boolean; includeToc?: boolean },
): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const entry = raw as Record<string, unknown>;
  if (!Array.isArray(entry.translations)) return raw;

  const rawTranslations = entry.translations as Array<Record<string, unknown>>;
  const availableLocales = rawTranslations
    .map((tr) => (typeof tr?.locale === "string" ? tr.locale : ""))
    .filter(Boolean);

  const reqLocale = opts.locale?.trim();
  const normalizedTarget = reqLocale ? normalizeLocaleTag(reqLocale) : null;
  const filtered = reqLocale
    ? rawTranslations.filter((tr) => {
        const loc = typeof tr?.locale === "string" ? tr.locale : "";
        return (
          Boolean(loc) &&
          ((normalizedTarget && normalizeLocaleTag(loc) === normalizedTarget) ||
            loc.toLowerCase() === reqLocale.toLowerCase())
        );
      })
    : rawTranslations;

  const translations = filtered.map(({ renderedHtml, toc, ...rest }) => ({
    ...rest,
    ...(opts.includeRenderedHtml === true ? { renderedHtml } : {}),
    ...(opts.includeToc === true ? { toc } : {}),
  }));

  return { ...entry, availableLocales, translations };
}

function applyShorthandTranslation(
  args: Record<string, unknown>,
  translations: Array<Record<string, unknown> & { locale: string }>,
  defaultLocale: string,
): void {
  const title = str(args.title);
  const summary = str(args.summary);
  const contentMd = str(args.contentMd);
  if (!title && contentMd === undefined && summary === undefined) return;
  const targetLocale = str(args.locale) ?? defaultLocale;
  const idx = translations.findIndex((t) => t.locale === targetLocale);
  const base =
    idx >= 0 ? translations[idx]! : { locale: targetLocale, title: "", summary: "", contentMd: "" };
  const merged = {
    ...base,
    ...(title !== undefined ? { title } : {}),
    ...(summary !== undefined ? { summary } : {}),
    ...(contentMd !== undefined ? { contentMd } : {}),
  };
  if (idx >= 0) translations[idx] = merged;
  else translations.push(merged);
}

interface EntryWriteDefaults {
  slug: string;
  type: string;
  status: string;
  pinned: boolean;
  listed: boolean;
  allowRawHtml?: boolean;
  coverImage: string | null;
  publishedAt: string | null;
  tagSlugs: string[];
}

function buildEntryWriteBody(
  args: Record<string, unknown>,
  defaults: EntryWriteDefaults,
  translations: unknown[],
): Record<string, unknown> {
  return {
    slug: str(args.slug) ?? defaults.slug,
    type: str(args.type) ?? defaults.type,
    status: str(args.status) ?? defaults.status,
    pinned: bool(args.pinned) ?? defaults.pinned,
    listed: bool(args.listed) ?? defaults.listed,
    ...(args.allowRawHtml !== undefined
      ? { allowRawHtml: bool(args.allowRawHtml) ?? false }
      : defaults.allowRawHtml !== undefined
        ? { allowRawHtml: defaults.allowRawHtml }
        : {}),
    coverImage:
      args.coverImage === undefined
        ? defaults.coverImage
        : args.coverImage === null
          ? null
          : (str(args.coverImage) ?? null),
    ...(args.password !== undefined
      ? { password: args.password === null ? null : (str(args.password) ?? "") }
      : {}),
    ...(args.passwordHint !== undefined
      ? { passwordHint: args.passwordHint === null ? null : (str(args.passwordHint) ?? null) }
      : {}),
    publishedAt:
      args.publishedAt === undefined
        ? defaults.publishedAt
        : normalizeOptionalIsoDate(args.publishedAt),
    tagSlugs: Array.isArray(args.tagSlugs) ? args.tagSlugs : defaults.tagSlugs,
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
        type: ENTRY_WRITE_PROPS.type,
        status: ENTRY_WRITE_PROPS.status,
        sort: {
          type: "string",
          enum: ["updated", "created", "published"],
          description: "Sort order (default: updated).",
        },
        ...paginationProps(100),
      },
    },
    mutating: false,
    anyPermissions: ENTRY_PERMISSIONS,
    execute: mcpApiExec(
      false,
      (a) => {
        const { limit, offset } = resolveMcpPagination(a, { maxLimit: 100 });
        return {
          path: `/v1/admin/entries${mcpQuery({ type: str(a.type), status: str(a.status), sort: str(a.sort), limit, offset })}`,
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
    anyPermissions: ENTRY_PERMISSIONS,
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
    description: `Create a new blog post or page. Provide either a translations array or shorthand title + contentMd (uses site defaultLocale when locale is omitted). ${IMAGE_UPLOAD_HINT} ${LIVE_WIDGET_HINT}`,
    inputSchema: {
      type: "object",
      properties: {
        ...ENTRY_WRITE_PROPS,
        slug: {
          type: "string",
          description: "Optional custom URL slug; leave empty to default to the numeric entry ID.",
        },
      },
    },
    mutating: true,
    anyPermissions: ENTRY_PERMISSIONS,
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
      const body = buildEntryWriteBody(
        args,
        {
          slug: "",
          type: "post",
          status: "draft",
          pinned: false,
          listed: true,
          coverImage: null,
          publishedAt: null,
          tagSlugs: [],
        },
        translations ?? [],
      );
      return toMcpResult(
        await callMcpApi(ctx, "/v1/admin/entries", { method: "POST", body }),
        true,
      );
    },
  },
  {
    name: "update_entry",
    description: `Update an existing entry by ID. Fetches current entry state and merges provided fields. ${IMAGE_UPLOAD_HINT} ${LIVE_WIDGET_HINT}`,
    inputSchema: {
      type: "object",
      properties: { id: { type: "integer" }, ...ENTRY_WRITE_PROPS },
      required: ["id"],
    },
    mutating: true,
    anyPermissions: ENTRY_PERMISSIONS,
    async execute(args, ctx) {
      const id = num(args.id) ?? 0;
      const currentRes = await callMcpApi(ctx, `/v1/admin/entries/${id}?includeRenderedHtml=0`);
      if (!currentRes.ok) return toMcpResult(currentRes, false);
      const cur = currentRes.data as EntryWriteDefaults & {
        tagSlugs?: string[];
        translations: Array<Record<string, unknown> & { locale: string }>;
      };
      const translations = Array.isArray(args.translations)
        ? args.translations
        : [...cur.translations];
      if (!Array.isArray(args.translations)) {
        applyShorthandTranslation(args, translations, cur.translations[0]?.locale ?? "zh-CN");
      }
      const body = buildEntryWriteBody(
        args,
        { ...cur, tagSlugs: cur.tagSlugs ?? [] },
        translations,
      );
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
    anyPermissions: ENTRY_PERMISSIONS,
    execute: mcpApiExec(true, (a) => ({
      path: `/v1/admin/entries/${num(a.id) ?? 0}`,
      method: "DELETE",
    })),
  },
];
