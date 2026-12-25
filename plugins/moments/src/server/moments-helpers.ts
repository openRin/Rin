import type { MomentTranslationsMap } from "@openrin/blog-core/contracts";
import type { UserDTO } from "@openrin/contracts";
import { hasPermission } from "@openrin/core";
import type { ServerErrorKey } from "@openrin/i18n";
import { normalizeLocaleTag } from "@openrin/i18n/routing";
import type { MarkdownPluginHooks } from "@openrin/markdown/edge";
import { AppError } from "@openrin/server/errors";

export async function compileMomentHtml(
  contentMd: string,
  suppliedHtml?: string,
  markdownHooks?: MarkdownPluginHooks,
): Promise<string> {
  const { renderMarkdownEdgeFallback, sanitizeRenderedHtml } = await import(
    "@openrin/markdown/edge"
  );
  if (suppliedHtml && suppliedHtml.trim().length > 0) {
    return sanitizeRenderedHtml(suppliedHtml, { allowStyleBlocks: true });
  }
  return (await renderMarkdownEdgeFallback(contentMd, { ...markdownHooks, allowStyleBlocks: true }))
    .renderedHtml;
}

export function sanitizeMediaUrls(media: readonly string[]): string[] {
  const safe: string[] = [];
  for (const raw of media) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith("/blob/") || /^https?:\/\//i.test(trimmed)) {
      safe.push(trimmed);
    }
  }
  return safe;
}

export async function sanitizeMomentTranslations(
  raw: Record<string, { contentMd: string; renderedHtml?: string }> | undefined,
  markdownHooks?: MarkdownPluginHooks,
): Promise<MomentTranslationsMap> {
  const clean: MomentTranslationsMap = {};
  if (!raw) return clean;

  for (const [key, value] of Object.entries(raw)) {
    const locale = normalizeLocaleTag(key);
    if (!locale) {
      continue;
    }
    const contentMd = value.contentMd.trim();
    if (!contentMd) {
      continue;
    }
    clean[locale] = {
      contentMd,
      renderedHtml: await compileMomentHtml(contentMd, value.renderedHtml, markdownHooks),
    };
  }
  return clean;
}

export function isMissingMomentRenderVersionColumnError(err: unknown): boolean {
  return (
    err instanceof Error &&
    /(?:no such column:\s*(?:m\.)?render_version|no column named render_version)/i.test(err.message)
  );
}

export function assertCanManageMoments(role: UserDTO["role"]): void {
  if (!hasPermission(role, "moments:manage:any") && !hasPermission(role, "moments:manage:own")) {
    throw new AppError("FORBIDDEN", 403, "moments.insufficientPermission");
  }
}

export function assertMomentManagePermission(
  role: UserDTO["role"],
  isOwner: boolean,
  errorKey: ServerErrorKey = "moments.notOwner",
): void {
  if (
    !hasPermission(role, "moments:manage:any") &&
    !hasPermission(role, "moments:manage:own", { isOwner })
  ) {
    throw new AppError("FORBIDDEN", 403, errorKey);
  }
}
