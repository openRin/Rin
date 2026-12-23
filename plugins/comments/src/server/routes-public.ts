import {
  buildEventRequestContext,
  PUBLIC_ENTRY_VIEWABLE_SQL,
  sanitizeCommentMetaItems,
} from "@openrin/blog-core";
import {
  BLOG_SETTING_KEYS,
  buildEntryPath,
  type CommentStatus,
  CreateCommentSchema,
  DEFAULT_ENTRIES_CONFIG,
  normalizePostPermalinkFormat,
  type StoredEntriesConfig,
} from "@openrin/blog-core/contracts";
import type { InferOutput } from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import { DEFAULT_I18N_SETTINGS, SETTING_KEYS } from "@openrin/core";
import type {
  PluginRuntimeContext,
  StoredTurnstilePublic,
  TurnstileService,
} from "@openrin/plugin-kernel/server";
import type { ServerEnv } from "@openrin/server";
import { resolveTaskQueue } from "@openrin/server/bindings";
import { AppError, validateJson } from "@openrin/server/errors";
import { checkRateLimit, rateLimit } from "@openrin/server/rate-limit";
import { safeJsonParse } from "@openrin/server/utils";
import {
  enqueuePublicCommentNotifications,
  type PublicCommentParentRow,
} from "./comment-notifications.ts";
import {
  buildCreatedCommentDto,
  insertCommentRow,
  pickEntryTitle,
  resolveSiteOrigin,
} from "./comment-write-helpers.ts";
import { resolveCommentAvatar } from "./gravatar.ts";
import { hydrateCommentDtos } from "./hydrate-comments.ts";
import { mapPublicCommentRow, type PublicCommentRow, sanitizeUrl } from "./mappers.ts";
import { parseCommentsConfigJson } from "./settings.ts";

export function createPublicCommentsRoutes(
  getTurnstile?: () => TurnstileService | undefined,
  emit?: PluginRuntimeContext["emit"],
) {
  const app = new Router<ServerEnv>();

  app.get("/", async (c) => {
    const entryId = Number.parseInt(c.req.query("entryId") ?? "", 10);
    if (!Number.isFinite(entryId) || entryId < 1) {
      throw new AppError("BAD_REQUEST", 400, "comments.validEntryIdRequired");
    }

    const rawDb = c.get("rawDb");
    const [rowsRes, cfgRes] = await rawDb.batch([
      rawDb
        .prepare(
          `SELECT c.*, u.display_name AS user_display_name, u.avatar_url AS user_avatar FROM comments c INNER JOIN entries e ON e.id = c.entry_id LEFT JOIN users u ON c.user_id = u.id WHERE c.entry_id = ? AND c.status = 'approved' AND ${PUBLIC_ENTRY_VIEWABLE_SQL} ORDER BY c.created_at ASC, c.id ASC`,
        )
        .bind(entryId),
      rawDb
        .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
        .bind(BLOG_SETTING_KEYS.COMMENTS_CONFIG),
    ]);
    const cfgRow = cfgRes?.results?.[0] as { value_json?: string } | undefined;
    const commentsCfg = parseCommentsConfigJson(cfgRow?.value_json);
    const rows = (rowsRes?.results ?? []) as PublicCommentRow[];
    const items = rows.map((r) => mapPublicCommentRow(r, commentsCfg));
    await hydrateCommentDtos(c.get("pluginHost"), rawDb, {
      scope: "public",
      entryId,
      items,
    });

    c.header("Cache-Control", "public, max-age=15, s-maxage=60, stale-while-revalidate=300");
    return c.json({ items });
  });

  app.post(
    "/",
    rateLimit({ scope: "comments:create", limit: 20, windowSec: 60, skipAdmin: true }),
    validateJson(CreateCommentSchema, "comments.invalidPayload"),
    async (c) => {
      const db = c.get("db");
      const input = c.req.valid<InferOutput<typeof CreateCommentSchema>>("json");
      const user = c.get("user");
      const isAdmin = user?.role === "admin";
      const hasParent = input.parentId !== null && input.parentId !== undefined;

      if (!user && !input.guestName.trim()) {
        throw new AppError("VALIDATION_ERROR", 400, "comments.guestNameRequired");
      }

      const reqCtx = buildEventRequestContext(c.req.raw);
      const host = c.get("pluginHost");
      if (host) {
        const decision = await host.kernel.events.bail("comment:before-create", {
          entryId: input.entryId,
          content: input.content,
          guestName: input.guestName,
          guestEmail: input.guestEmail,
          request: reqCtx,
        });
        if (decision && typeof decision === "object" && "reject" in decision && decision.reject) {
          throw AppError.raw(
            "FORBIDDEN",
            403,
            (decision as { reason?: string }).reason || "Comment rejected by plugin",
          );
        }
      }

      const preStmts: D1PreparedStatement[] = [
        db
          .prepare("SELECT key, value_json FROM site_settings WHERE key IN (?, ?, ?, ?, ?)")
          .bind(
            SETTING_KEYS.TURNSTILE_PUBLIC,
            SETTING_KEYS.TURNSTILE_SECRET,
            BLOG_SETTING_KEYS.COMMENTS_CONFIG,
            BLOG_SETTING_KEYS.ENTRIES_CONFIG,
            SETTING_KEYS.I18N_CONFIG,
          ),
        db
          .prepare(
            `SELECT e.id, e.slug, e.type, e.status, e.published_at, e.updated_at FROM entries e WHERE e.id = ? AND ${PUBLIC_ENTRY_VIEWABLE_SQL} LIMIT 1`,
          )
          .bind(input.entryId),
        db
          .prepare(
            "SELECT locale, title FROM entry_translations WHERE entry_id = ? ORDER BY sort_order ASC, id ASC",
          )
          .bind(input.entryId),
      ];
      if (hasParent) {
        preStmts.push(
          db
            .prepare(
              "SELECT c.id, c.guest_name, c.guest_email, c.user_id, c.content, u.display_name AS user_display_name, u.email AS parent_user_email, u.role AS parent_user_role FROM comments c LEFT JOIN users u ON c.user_id = u.id WHERE c.id = ? AND c.entry_id = ? AND c.status = 'approved' LIMIT 1",
            )
            .bind(input.parentId, input.entryId),
        );
      }

      const preResults = await db.batch(preStmts);
      const settingsRows = (preResults[0]?.results ?? []) as Array<{
        key: string;
        value_json: string;
      }>;
      const settingsMap = new Map(settingsRows.map((r) => [r.key, r.value_json]));

      if (!isAdmin) {
        const turnstile = getTurnstile?.();
        if (turnstile) {
          const turnstilePub = safeJsonParse<StoredTurnstilePublic>(
            settingsMap.get(SETTING_KEYS.TURNSTILE_PUBLIC),
            { enabled: false, siteKey: "" },
          );
          const turnstileSecret = safeJsonParse<string>(
            settingsMap.get(SETTING_KEYS.TURNSTILE_SECRET),
            "",
          );
          await turnstile.verifyWithConfig(
            turnstilePub,
            turnstileSecret,
            input.turnstileToken,
            c.req.header("CF-Connecting-IP") ?? undefined,
          );
        }
      }

      const entry = (preResults[1]?.results?.[0] ?? null) as {
        id: number;
        slug: string;
        type: string;
        status: string;
        published_at?: string | null;
        updated_at?: string | null;
      } | null;
      if (!entry) {
        throw new AppError("NOT_FOUND", 404, "entries.publishedNotFound");
      }

      const parentRow = hasParent
        ? ((preResults[3]?.results?.[0] ?? null) as PublicCommentParentRow | null)
        : null;
      if (hasParent && !parentRow) {
        throw new AppError("BAD_REQUEST", 400, "comments.invalidParent");
      }

      const i18nCfg = safeJsonParse<{ defaultLocale?: string }>(
        settingsMap.get(SETTING_KEYS.I18N_CONFIG),
        DEFAULT_I18N_SETTINGS,
      );
      const defaultLocale = i18nCfg.defaultLocale || DEFAULT_I18N_SETTINGS.defaultLocale;
      const entryTranslations = (preResults[2]?.results ?? []) as Array<{
        locale: string;
        title: string;
      }>;
      const entryTitle = pickEntryTitle(entryTranslations, defaultLocale, entry.slug);

      const commentsCfg = parseCommentsConfigJson(
        settingsMap.get(BLOG_SETTING_KEYS.COMMENTS_CONFIG),
      );

      const ip = reqCtx.ip;

      if (!isAdmin && commentsCfg.cooldownSeconds > 0) {
        const cooldownKey = user ? `user:${user.id}` : `ip:${ip}`;
        const cooldown = await checkRateLimit(c.env, {
          scope: `comments:cooldown:${commentsCfg.cooldownSeconds}`,
          key: cooldownKey,
          limit: 1,
          windowSec: commentsCfg.cooldownSeconds,
        });
        if (!cooldown.allowed) {
          c.header("Retry-After", String(cooldown.retryAfterSec));
          throw new AppError("RATE_LIMITED", 429, "comments.cooldownActive", {
            params: { seconds: cooldown.retryAfterSec },
          });
        }
      }

      const status: CommentStatus =
        commentsCfg.requireApproval && !isAdmin ? "pending" : "approved";
      const safeWebsite = sanitizeUrl(input.guestWebsite) ?? "";
      const nowIso = new Date().toISOString();
      const rawDb = c.get("rawDb");

      const { inserted: row } = await insertCommentRow({
        db,
        rawDb,
        emit,
        bumpEpoch: status === "approved",
        row: {
          entry_id: input.entryId,
          user_id: user ? user.id : null,
          parent_id: input.parentId ?? null,
          guest_name: user ? user.displayName : input.guestName.trim(),
          guest_email: user ? (user.email ?? "") : input.guestEmail.trim(),
          guest_website: safeWebsite,
          content: input.content.trim(),
          status,
          created_at: nowIso,
          updated_at: nowIso,
        },
      });

      const dto = buildCreatedCommentDto(
        row,
        user ? user.displayName : row.guest_name,
        resolveCommentAvatar(user?.avatarUrl, row.guest_email, commentsCfg),
        Boolean(user),
      );

      const entriesCfg = safeJsonParse<Partial<StoredEntriesConfig>>(
        settingsMap.get(BLOG_SETTING_KEYS.ENTRIES_CONFIG),
        DEFAULT_ENTRIES_CONFIG,
      );
      const pagePath = buildEntryPath(
        {
          id: entry.id,
          slug: entry.slug,
          type: entry.type,
          publishedAt: entry.published_at,
          updatedAt: entry.updated_at,
        },
        normalizePostPermalinkFormat(entriesCfg.postPermalinkFormat),
      );

      const siteOrigin = resolveSiteOrigin(c.env.SITE_ORIGIN, c.req.url);
      if (resolveTaskQueue(c.env)) {
        await enqueuePublicCommentNotifications(c.env, {
          dto,
          status,
          isAdmin,
          authorEmail: user ? (user.email ?? "") : input.guestEmail.trim(),
          authorUserId: user?.id ?? null,
          entrySlug: entry.slug,
          entryPath: pagePath,
          entryTitle,
          entryType: entry.type,
          parentRow,
          commentsCfg,
          siteOrigin,
        });
      }

      const rawCountry = (reqCtx.cf?.country ?? "").trim().toUpperCase();
      const emitPromise = host?.kernel.events
        .parallel("comment:after-create", {
          db: rawDb as never,
          env: c.env as unknown as Record<string, unknown>,
          entryId: input.entryId,
          commentId: dto.id,
          status: dto.status,
          authorName: dto.authorName || "Guest",
          pagePath,
          ip,
          region: /^[A-Z]{2}$/.test(rawCountry) ? rawCountry : "unknown",
          referer: reqCtx.headers.referer ?? "",
          siteOrigin,
          request: reqCtx,
          comment: dto,
          source: "public",
        })
        .catch((err) => {
          console.error("[comments] comment:after-create hook error:", err);
        });

      if (emitPromise) await emitPromise;
      // Never leak internal pluginMeta set during after-create to public 201 responses.
      delete dto.pluginMeta;
      if (dto.meta !== undefined) {
        const cleanedMeta = sanitizeCommentMetaItems(dto.meta);
        if (cleanedMeta.length > 0) dto.meta = cleanedMeta;
        else delete dto.meta;
      }
      return c.json({ comment: dto }, 201);
    },
  );

  return app;
}
