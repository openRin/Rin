import type { SupportedLocale } from "@openrin/contracts";
import type {
  NotificationEventDefinition,
  NotificationEventTemplate,
} from "@openrin/plugin-kernel/server";

const EXCERPT_MAX_CHARS = 120;

export function truncateCommentExcerpt(text: string, maxChars = EXCERPT_MAX_CHARS): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, maxChars).trimEnd()}…`;
}

function normalizeOrigin(siteOrigin: string): string {
  return siteOrigin.trim().replace(/\/+$/, "");
}

function buildEntryCommentUrl(
  siteOrigin: string,
  slug: string,
  entryType: string,
  commentId?: number,
  entryPath?: string,
): string {
  const origin = normalizeOrigin(siteOrigin);
  if (!slug && !entryPath) return origin;
  const hash =
    typeof commentId === "number" && Number.isFinite(commentId) && commentId > 0
      ? `#comment-${commentId}`
      : "#comments";
  const basePath = entryPath?.startsWith("/")
    ? entryPath
    : entryType === "page"
      ? `/${slug}`
      : `/post/${slug}`;
  const path = `${basePath}${hash}`;
  return origin ? `${origin}${path}` : path;
}

function buildAdminCommentsUrl(siteOrigin: string, pending: boolean): string {
  const origin = normalizeOrigin(siteOrigin);
  const path = pending ? "/admin/comments?status=pending" : "/admin/comments";
  return origin ? `${origin}${path}` : path;
}

const COMMENT_STATUS_LABELS: Record<string, Record<SupportedLocale, string>> = {
  pending: { en: "Pending review", "zh-CN": "待审核", "zh-TW": "待審核", ja: "承認待ち" },
  approved: { en: "Approved", "zh-CN": "已通过", "zh-TW": "已通過", ja: "承認済み" },
  rejected: { en: "Rejected", "zh-CN": "已拒绝", "zh-TW": "已拒絕", ja: "却下済み" },
};

const FALLBACK_PARENT_AUTHOR: Record<SupportedLocale, string> = {
  en: "a reader",
  "zh-CN": "某位读者",
  "zh-TW": "某位讀者",
  ja: "読者",
};

export function extractCommentVars(
  payload: Record<string, unknown>,
  ctx: {
    readonly siteName: string;
    readonly siteOrigin: string;
    readonly locale?: SupportedLocale;
    readonly timezone?: string;
  },
  options: { pending: boolean; isReply?: boolean; anchorCommentId?: boolean },
): Record<string, string> {
  const comment = (payload.comment as Record<string, unknown> | undefined) ?? {};
  const commentId = Number(comment.id);
  const slug = String(payload.entrySlug ?? "").trim();
  const entryTitle = String(payload.entryTitle ?? "").trim() || slug;
  const entryType = String(payload.entryType ?? "post").trim() || "post";
  const author = String(comment.authorName ?? "").trim();
  const avatarUrl = String(comment.authorAvatar ?? "").trim();
  const content = String(comment.content ?? "");
  const status = String(comment.status ?? (options.pending ? "pending" : "approved"));
  const rawParentAuthor = String(payload.parentAuthor ?? "").trim();
  const parentAuthor =
    rawParentAuthor ||
    (options.isReply ? (FALLBACK_PARENT_AUTHOR[ctx.locale ?? "en"] ?? "a reader") : "");
  const parentContent = String(payload.parentContent ?? "").trim();
  const statusEntry = COMMENT_STATUS_LABELS[status];

  const rawEntryPath = typeof payload.entryPath === "string" ? payload.entryPath.trim() : "";
  return {
    title: entryTitle,
    entryTitle,
    entrySlug: slug,
    entryType,
    author,
    avatarUrl,
    content,
    parentAuthor,
    parentContent,
    status,
    statusLabel: statusEntry ? (statusEntry[ctx.locale ?? "en"] ?? statusEntry.en) : status,
    url: buildEntryCommentUrl(
      ctx.siteOrigin,
      slug,
      entryType,
      options.anchorCommentId ? commentId : undefined,
      rawEntryPath || undefined,
    ),
    adminUrl: buildAdminCommentsUrl(ctx.siteOrigin, options.pending),
  };
}

export const SAMPLE_COMMENT_AVATAR_URL =
  "https://www.gravatar.com/avatar/00000000000000000000000000000000?d=identicon";

export const COMMENT_SAMPLE_BASE = {
  entrySlug: "hello-rin",
  entryTitle: "Hello Rin",
  entryType: "post",
};

type LocalePair = Record<SupportedLocale, readonly [string, string]>;
export type CommentEventSpec = {
  id: string;
  audience: "admin" | "recipient";
  meta: LocalePair;
  templates: LocalePair;
  variables: readonly string[];
  extractOpts: Parameters<typeof extractCommentVars>[2];
  sample: Record<string, unknown>;
};

export function defineCommentEvent(spec: CommentEventSpec): NotificationEventDefinition {
  const i18n = {} as Record<SupportedLocale, { name: string; description: string }>;
  const defaultTemplates = {} as Record<SupportedLocale, NotificationEventTemplate>;
  for (const loc of ["zh-CN", "zh-TW", "en", "ja"] as const) {
    i18n[loc] = { name: spec.meta[loc][0], description: spec.meta[loc][1] };
    defaultTemplates[loc] = { subject: spec.templates[loc][0], body: spec.templates[loc][1] };
  }
  return {
    id: spec.id,
    name: i18n.en.name,
    description: i18n.en.description,
    audience: spec.audience,
    i18n,
    variables: spec.variables,
    defaultTemplate: defaultTemplates.en,
    defaultTemplates,
    extractVars: (payload, ctx) => extractCommentVars(payload, ctx, spec.extractOpts),
    samplePayload: spec.sample,
  };
}
