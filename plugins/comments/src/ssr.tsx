/** @jsxImportSource @openrin/jsx */
import { resolveCommentMetaItems } from "@openrin/blog-core";
import {
  BLOG_SETTING_KEYS,
  type CommentDTO,
  type CommentStatus,
} from "@openrin/blog-core/contracts";
import { resolveEffectiveTimeZone } from "@openrin/contracts/lite";
import { defineSsrPlugin, type SsrRegistryService } from "@openrin/plugin-kernel/ssr";
import {
  getActiveReadTraceDeps,
  registerSettingProvenance,
  registerTableProvenance,
  traceJsonSettingRead,
} from "@openrin/server/input-provenance";
import type { ThemeSiteViewModel } from "@openrin/theme-sdk";
import { registerCommentsPublicI18n } from "./i18n/public.ts";
import { COMMENTS_SETTING_PROVENANCE_RULES, COMMENTS_TABLE_PROVENANCE } from "./provenance.ts";
import { normalizeGravatarBaseUrl, resolveCommentAvatar } from "./server/gravatar.ts";
import { parseCommentsConfigJson } from "./server/settings.ts";
import { StaticComments } from "./ssr/StaticComments.tsx";

registerCommentsPublicI18n();

export const commentsSsrPlugin = defineSsrPlugin({
  id: "comments",
  inject: ["ssr"],
  apply(ctx) {
    const ssr = ctx.require("ssr") as SsrRegistryService;
    ctx.onDispose(registerTableProvenance(COMMENTS_TABLE_PROVENANCE));
    for (const rule of COMMENTS_SETTING_PROVENANCE_RULES) {
      ctx.onDispose(registerSettingProvenance(rule));
    }
    ctx.onDispose(
      ssr.extendPageBatch("entry", ({ db, params }) => {
        const subQuery = params.subQuery as string | undefined;
        const bindArgs = params.bindArgs as unknown[] | undefined;
        if (!subQuery || !bindArgs) return null;
        return {
          statements: [
            db
              .prepare(
                `SELECT c.id, c.entry_id, c.parent_id, c.guest_name, c.guest_email, c.guest_website, c.user_id, c.content, c.status, c.created_at, u.display_name AS user_display_name, u.avatar_url AS user_avatar FROM comments c LEFT JOIN users u ON c.user_id = u.id WHERE c.entry_id = ${subQuery} AND c.status = 'approved' ORDER BY c.created_at ASC, c.id ASC`,
              )
              .bind(...bindArgs),
            db
              .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
              .bind(BLOG_SETTING_KEYS.COMMENTS_CONFIG),
          ],
          parse(results, state) {
            const rows = (results[0]?.results ?? []) as Array<{
              id: number;
              entry_id: number;
              parent_id: number | null;
              guest_name: string;
              guest_email: string;
              guest_website: string;
              user_id: number | null;
              content: string;
              status: string;
              created_at: string;
              user_display_name: string | null;
              user_avatar: string | null;
            }>;
            const cfgRow = results[1]?.results?.[0] as { value_json?: string } | undefined;
            const readDeps = getActiveReadTraceDeps(db);
            const resolvedEntryId =
              typeof (state as { entryId?: unknown }).entryId === "number"
                ? (state as { entryId: number }).entryId
                : rows[0]?.entry_id;
            if (readDeps && typeof resolvedEntryId === "number" && resolvedEntryId > 0) {
              readDeps.delete("table:comments");
              readDeps.add(`comments:entry:${resolvedEntryId}`);
            }
            const commentsCfg = traceJsonSettingRead(
              BLOG_SETTING_KEYS.COMMENTS_CONFIG,
              parseCommentsConfigJson(cfgRow?.value_json),
              readDeps,
            );
            const avatarCfg = rows.length
              ? {
                  gravatarEnabled: commentsCfg.gravatarEnabled,
                  gravatarBaseUrl:
                    commentsCfg.gravatarEnabled === false
                      ? undefined
                      : normalizeGravatarBaseUrl(commentsCfg.gravatarBaseUrl),
                }
              : commentsCfg;
            state.comments = rows.map(
              (r): CommentDTO => ({
                id: r.id,
                entryId: r.entry_id,
                parentId: r.parent_id ?? null,
                authorName: r.user_display_name ?? (r.guest_name || "Guest"),
                authorAvatar: resolveCommentAvatar(r.user_avatar, r.guest_email, avatarCfg),
                authorWebsite: r.guest_website || null,
                isRegisteredUser: Boolean(r.user_id),
                content: r.content,
                status: r.status as CommentStatus,
                createdAt: r.created_at,
              }),
            );
          },
        };
      }),
    );

    ctx.onDispose(
      ssr.addSlot("entry:after-content", ({ mode, site, model, renderIsland }) => {
        if (mode !== "entry") return null;
        const s = site as unknown as ThemeSiteViewModel & {
          turnstileSiteKey?: string;
          timezone?: string;
        };
        const m = model as {
          entry: { id: number };
          comments: CommentDTO[];
          extras?: Record<string, unknown>;
        };
        const resolvedComments = (m.comments ?? []).map((comment) => {
          const meta = resolveCommentMetaItems(comment, m.extras);
          return meta.length > 0 ? { ...comment, meta } : comment;
        });
        const timezone = resolveEffectiveTimeZone(s.timezone, s.defaultLocale ?? s.locale);
        return StaticComments({
          entryId: m.entry.id,
          comments: resolvedComments,
          locale: s.locale,
          timezone,
          turnstileSiteKey: s.turnstileSiteKey,
          t: s.t,
          renderIsland: renderIsland as never,
        });
      }),
    );
  },
});

export default commentsSsrPlugin;
