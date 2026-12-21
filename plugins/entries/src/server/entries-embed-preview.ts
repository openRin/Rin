import { type InferOutput, v } from "@openrin/contracts";
import type { Router } from "@openrin/contracts/router";
import type { ServerEnv } from "@openrin/server";
import { requireAnyPermission } from "@openrin/server/auth";
import { setCacheScope, skipD1Bookmark } from "@openrin/server/cache-scope";
import { validateJson } from "@openrin/server/errors";

const EMBED_TYPE_RE = /^[a-z][a-z0-9_-]{0,31}$/;
const EMBED_KEY_RE = /^[a-zA-Z0-9._-]{1,128}$/;

const PreviewEmbedRefSchema = v.object({
  type: v.pipe(v.string(), v.trim(), v.regex(EMBED_TYPE_RE)),
  key: v.pipe(v.string(), v.trim(), v.regex(EMBED_KEY_RE)),
});

export const PreviewEmbedsSchema = v.object({
  embeds: v.pipe(v.array(PreviewEmbedRefSchema), v.minLength(1), v.maxLength(20)),
  locale: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(32))),
  entrySlug: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(200))),
});

type PreviewEmbedsInput = InferOutput<typeof PreviewEmbedsSchema>;

type ProseEmbedResolverFn = (input: {
  env: ServerEnv["Bindings"];
  db: D1Database;
  html: string;
  entry: Record<string, unknown>;
  locale: string;
}) => Promise<string>;

type ProseEmbedAssetUrlsFn = () => Promise<string[]>;

export function extractPreviewSegments(
  resolvedHtml: string,
  refs: readonly { type: string; key: string }[],
  nonce: string,
): Record<string, string | null> {
  const items: Record<string, string | null> = {};
  for (let idx = 0; idx < refs.length; idx++) {
    const ref = refs[idx]!;
    const id = `${ref.type}:${ref.key}`;
    const startMarker = `<!--rin-ep:${nonce}:${idx}-->`;
    const endMarker = `<!--/rin-ep:${nonce}:${idx}-->`;
    const startPos = resolvedHtml.indexOf(startMarker);
    const endPos =
      startPos >= 0 ? resolvedHtml.indexOf(endMarker, startPos + startMarker.length) : -1;
    if (startPos < 0 || endPos < 0) {
      items[id] = null;
      continue;
    }
    const segment = resolvedHtml.slice(startPos + startMarker.length, endPos).trim();
    const emptyPlaceholder = `<div class="rin-embed" data-rin-embed="${ref.type}" data-rin-embed-key="${ref.key}"></div>`;
    items[id] = !segment || segment === emptyPlaceholder ? null : segment;
  }
  return items;
}

export function registerEntryEmbedPreviewRoute(app: Router<ServerEnv>): void {
  app.post(
    "/embeds/preview",
    requireAnyPermission(["entries:manage:own", "entries:manage:any"]),
    validateJson(PreviewEmbedsSchema, "entries.invalidPayload"),
    async (c) => {
      setCacheScope(c, "none");
      skipD1Bookmark(c);
      c.header("Cache-Control", "no-store");

      const input = c.req.valid<PreviewEmbedsInput>("json");
      const seen = new Set<string>();
      const unique: Array<{ type: string; key: string }> = [];
      for (const ref of input.embeds) {
        const id = `${ref.type}:${ref.key}`;
        if (seen.has(id)) continue;
        seen.add(id);
        unique.push({ type: ref.type, key: ref.key });
      }

      const kernel = c.get("pluginHost")?.kernel;
      const resolver = kernel?.service("proseEmbedResolver" as never) as
        | ProseEmbedResolverFn
        | undefined;
      if (!resolver) {
        const emptyItems: Record<string, string | null> = {};
        for (const ref of unique) {
          emptyItems[`${ref.type}:${ref.key}`] = null;
        }
        return c.json({ items: emptyItems, stylesheets: [] });
      }

      const nonce = crypto.randomUUID().replace(/-/g, "").slice(0, 12);
      const combinedHtml = unique
        .map(
          (ref, idx) =>
            `<!--rin-ep:${nonce}:${idx}--><div class="rin-embed" data-rin-embed="${ref.type}" data-rin-embed-key="${ref.key}"></div><!--/rin-ep:${nonce}:${idx}-->`,
        )
        .join("");

      const locale = input.locale || "zh-CN";
      const resolvedHtml = await resolver({
        env: c.env,
        db: c.get("rawDb"),
        html: combinedHtml,
        entry: input.entrySlug ? { slug: input.entrySlug } : {},
        locale,
      });

      const items = extractPreviewSegments(resolvedHtml, unique, nonce);
      const getAssetUrls = kernel?.service("proseEmbedAssetUrls" as never) as
        | ProseEmbedAssetUrlsFn
        | undefined;
      const stylesheets = getAssetUrls ? await getAssetUrls() : [];

      return c.json({ items, stylesheets });
    },
  );
}
