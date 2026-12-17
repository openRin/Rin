import type { Permission, Role } from "@openrin/contracts";
import { hasPermission } from "@openrin/core";

export interface McpToolCatalogItem {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  mutating: boolean;
  anyPermissions?: readonly Permission[];
  owner?: string;
}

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

export const PLUGIN_MCP_TOOL_OWNERS: Record<string, string> = {
  list_entries: "entries",
  get_entry: "entries",
  create_entry: "entries",
  update_entry: "entries",
  delete_entry: "entries",
  list_media: "media",
  upload_media: "media",
  delete_media: "media",
  list_unexpected_media: "media",
  delete_unexpected_media: "media",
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

export const CORE_MCP_TOOL_NAMES = new Set(["get_site_info"]);

export const MCP_TOOL_CATALOG: readonly McpToolCatalogItem[] = [
  {
    name: "get_site_info",
    description: "Get site settings, enabled modules/locales, and the authenticated token owner.",
    inputSchema: { type: "object", properties: {} },
    mutating: false,
  },
  {
    name: "search_entries",
    owner: "search",
    description: "Full-text search across published entries with pagination.",
    inputSchema: {
      type: "object",
      properties: {
        q: { type: "string", description: "Search query string" },
        locale: { type: "string", description: "Optional locale (zh-CN, zh-TW, en, ja)" },
        ...paginationProps(50),
      },
      required: ["q"],
    },
    mutating: false,
  },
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
  },
  {
    name: "delete_entry",
    description: "Delete an entry by numeric ID.",
    inputSchema: { type: "object", properties: { id: { type: "integer" } }, required: ["id"] },
    mutating: true,
    anyPermissions: ["entries:manage:own", "entries:manage:any"],
  },
  {
    name: "list_moments",
    owner: "moments",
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
  },
  {
    name: "create_moment",
    owner: "moments",
    description: "Publish a new moment (short note).",
    inputSchema: {
      type: "object",
      properties: { contentMd: { type: "string" } },
      required: ["contentMd"],
    },
    mutating: true,
    anyPermissions: ["moments:manage:own", "moments:manage:any"],
  },
  {
    name: "update_moment",
    owner: "moments",
    description: "Update an existing moment by ID.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "integer" }, contentMd: { type: "string" } },
      required: ["id", "contentMd"],
    },
    mutating: true,
    anyPermissions: ["moments:manage:own", "moments:manage:any"],
  },
  {
    name: "delete_moment",
    owner: "moments",
    description: "Delete a moment by ID.",
    inputSchema: { type: "object", properties: { id: { type: "integer" } }, required: ["id"] },
    mutating: true,
    anyPermissions: ["moments:manage:own", "moments:manage:any"],
  },
  {
    name: "list_comments",
    owner: "comments",
    description: "List comments for moderation with pagination.",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["pending", "approved", "rejected"] },
        entryId: { type: "integer", description: "Optional entry ID filter." },
        ...paginationProps(100),
      },
    },
    mutating: false,
    anyPermissions: ["comments:moderate"],
  },
  {
    name: "create_comment",
    owner: "comments",
    description:
      "Create/import a comment on an entry (useful for migration and sync; bypasses Turnstile).",
    inputSchema: {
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
    mutating: true,
    anyPermissions: ["comments:moderate"],
  },
  {
    name: "update_comment",
    owner: "comments",
    description: "Update a comment's content, status, author info, or createdAt timestamp by ID.",
    inputSchema: {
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
    mutating: true,
    anyPermissions: ["comments:moderate"],
  },
  {
    name: "moderate_comment",
    owner: "comments",
    description: "Approve or reject a comment by ID.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "integer" },
        status: { type: "string", enum: ["pending", "approved", "rejected"] },
      },
      required: ["id", "status"],
    },
    mutating: true,
    anyPermissions: ["comments:moderate"],
  },
  {
    name: "delete_comment",
    owner: "comments",
    description: "Delete a comment by ID.",
    inputSchema: { type: "object", properties: { id: { type: "integer" } }, required: ["id"] },
    mutating: true,
    anyPermissions: ["comments:moderate"],
  },
  {
    name: "list_friends",
    owner: "friends",
    description: "List friend links with optional status filter and pagination.",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["pending", "approved", "rejected"] },
        ...paginationProps(100),
      },
    },
    mutating: false,
    anyPermissions: ["friends:manage"],
  },
  {
    name: "create_friend",
    owner: "friends",
    description: "Create a new friend link.",
    inputSchema: {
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
    mutating: true,
    anyPermissions: ["friends:manage"],
  },
  {
    name: "update_friend",
    owner: "friends",
    description: "Update a friend link by ID.",
    inputSchema: {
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
    mutating: true,
    anyPermissions: ["friends:manage"],
  },
  {
    name: "delete_friend",
    owner: "friends",
    description: "Delete a friend link by ID.",
    inputSchema: { type: "object", properties: { id: { type: "integer" } }, required: ["id"] },
    mutating: true,
    anyPermissions: ["friends:manage"],
  },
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
  },
  {
    name: "get_analytics_overview",
    owner: "analytics",
    description: "Get site-wide PV/UV analytics overview.",
    inputSchema: { type: "object", properties: {} },
    mutating: false,
    anyPermissions: ["site:manage"],
  },
];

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
  return MCP_TOOL_CATALOG.filter((tool) => canUseMcpTool(role, tool)).map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
  }));
}

export function listMcpToolsForRoleAndModules(
  role: Role,
  moduleStates: Readonly<Record<string, boolean>>,
  bundledPluginIds?: ReadonlySet<string>,
) {
  const out: Array<{ name: string; description: string; inputSchema: Record<string, unknown> }> =
    [];
  for (let i = 0; i < MCP_TOOL_CATALOG.length; i++) {
    const tool = MCP_TOOL_CATALOG[i]!;
    if (tool.owner) {
      if (bundledPluginIds && !bundledPluginIds.has(tool.owner)) continue;
      if (moduleStates[tool.owner] === false) continue;
    }
    if (!canUseMcpTool(role, tool)) continue;
    out.push({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
    });
  }
  return out;
}
