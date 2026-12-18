/** @jsxImportSource @openrin/jsx */
import type { CommentDTO, CommentStatus } from "@openrin/blog-core/contracts";
import { defineSsrPlugin, type SsrRegistryService } from "@openrin/plugin-kernel/ssr";
import type { ThemeSiteViewModel } from "@openrin/theme-sdk";
import { registerCommentsPublicI18n } from "./i18n/public.ts";
import { StaticComments } from "./ssr/StaticComments.tsx";

registerCommentsPublicI18n();

export const commentsSsrPlugin = defineSsrPlugin({
  id: "comments",
  inject: ["ssr"],
  apply(ctx) {
    const ssr = ctx.require("ssr") as SsrRegistryService;
    ctx.onDispose(
      ssr.extendPageBatch("entry", ({ db, params }) => {
        const subQuery = params.subQuery as string | undefined;
        const bindArgs = params.bindArgs as unknown[] | undefined;
        if (!subQuery || !bindArgs) return null;
        return {
          statements: [
            db
              .prepare(
                `SELECT c.id, c.entry_id, c.parent_id, c.guest_name, c.guest_website, c.user_id, c.content, c.status, c.created_at, u.display_name AS user_display_name, u.avatar_url AS user_avatar FROM comments c LEFT JOIN users u ON c.user_id = u.id WHERE c.entry_id = ${subQuery} AND c.status = 'approved' ORDER BY c.created_at ASC, c.id ASC`,
              )
              .bind(...bindArgs),
          ],
          parse(results, state) {
            const rows = (results[0]?.results ?? []) as Array<{
              id: number;
              entry_id: number;
              parent_id: number | null;
              guest_name: string;
              guest_website: string;
              user_id: number | null;
              content: string;
              status: string;
              created_at: string;
              user_display_name: string | null;
              user_avatar: string | null;
            }>;
            state.comments = rows.map(
              (r): CommentDTO => ({
                id: r.id,
                entryId: r.entry_id,
                parentId: r.parent_id ?? null,
                authorName: r.user_display_name ?? (r.guest_name || "Guest"),
                authorAvatar: r.user_avatar ?? null,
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
        const s = site as unknown as ThemeSiteViewModel & { turnstileSiteKey?: string };
        const m = model as { entry: { id: number }; comments: CommentDTO[] };
        return StaticComments({
          entryId: m.entry.id,
          comments: m.comments ?? [],
          locale: s.locale,
          turnstileSiteKey: s.turnstileSiteKey,
          t: s.t,
          renderIsland: renderIsland as never,
        });
      }),
    );
  },
});

export default commentsSsrPlugin;
