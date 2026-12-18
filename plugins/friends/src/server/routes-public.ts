import {
  ApplyFriendSchema,
  BLOG_SETTING_KEYS,
  type FriendDTO,
  type FriendStatus,
} from "@openrin/blog-core/contracts";
import { type MediaAssetDTO, v } from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import { prepareCacheEpochBumpStatement, SETTING_KEYS } from "@openrin/core";
import { prepInsert, type TableRow } from "@openrin/db";
import type { PluginRuntimeContext } from "@openrin/plugin-kernel/server";
import type { StoredTurnstilePublic, TurnstileService } from "@openrin/plugin-turnstile/server";
import type { ServerEnv } from "@openrin/server";
import { resolveTaskQueue } from "@openrin/server/bindings";
import { setCacheScope } from "@openrin/server/cache-scope";
import { AppError, validationErrorResponse } from "@openrin/server/errors";
import { rateLimit } from "@openrin/server/rate-limit";
import { DEFAULT_STORAGE_S3, type StoredStorageConfig } from "@openrin/server/settings-store";
import { enqueueTask } from "@openrin/server/task-queue";
import { safeJsonParse } from "@openrin/server/utils";
import { fetchFriendsPageFast } from "./fast-reader.ts";
import { resolveNextAppendRankKey } from "./friends-reorder.ts";
import type { StoredFriendsConfig } from "./settings.ts";

export function toFriendDto(row: TableRow<"friends">): FriendDTO {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    avatarUrl: row.avatar_url,
    siteUrl: row.site_url,
    rssUrl: row.rss_url,
    status: row.status as FriendStatus,
    healthStatus: row.health_status,
    lastCheckedAt: row.last_checked_at,
    sortOrder: row.sort_order,
    ...(typeof row.rank_key === "string" ? { rankKey: row.rank_key } : {}),
    createdAt: row.created_at,
  };
}

export function validateHttpUrl(raw: string): string {
  const parsed = new URL(raw);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new AppError("VALIDATION_ERROR", 400, "friends.httpUrlOnly");
  }
  return parsed.toString();
}

export function validateAvatarUrl(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith("/blob/")) {
    return trimmed;
  }
  if (/^https?:\/\//i.test(trimmed)) {
    return validateHttpUrl(trimmed);
  }
  throw new AppError("VALIDATION_ERROR", 400, "users.invalidAvatarUrl");
}

const MAX_PUBLIC_AVATAR_BYTES = 2 * 1024 * 1024;

export function createPublicFriendsRoutes(
  getTurnstile?: () => TurnstileService | undefined,
  emit?: PluginRuntimeContext["emit"],
) {
  const app = new Router<ServerEnv>();

  app.get("/", async (c) => {
    const { friends: items } = await fetchFriendsPageFast(c.get("db"));
    return c.json({ items });
  });

  app.post(
    "/apply",
    rateLimit({ scope: "friends:apply", limit: 15, windowSec: 60, skipAdmin: true }),
    async (c) => {
      const db = c.get("db");
      const user = c.get("user");
      const contentType = c.req.header("content-type") ?? "";
      const isMultipart = contentType.includes("multipart/form-data");

      let name = "";
      let description = "";
      let siteUrlRaw = "";
      let avatarUrlRaw = "";
      let rssUrlRaw: string | null = null;
      let turnstileToken = "";
      let avatarFile: File | null = null;

      if (isMultipart) {
        const contentLength = Number.parseInt(c.req.header("content-length") ?? "", 10);
        if (
          Number.isFinite(contentLength) &&
          contentLength > MAX_PUBLIC_AVATAR_BYTES + 256 * 1024
        ) {
          throw new AppError("VALIDATION_ERROR", 400, "media.fileSizeRange");
        }
        const body = await c.req.parseBody();
        const strField = (val: unknown) => (typeof val === "string" ? val.trim() : "");
        name = strField(body.name);
        description = strField(body.description);
        siteUrlRaw = strField(body.siteUrl);
        avatarUrlRaw = strField(body.avatarUrl);
        rssUrlRaw = strField(body.rssUrl) || null;
        turnstileToken = strField(body.turnstileToken);
        if (body.avatarFile instanceof File && body.avatarFile.size > 0) {
          avatarFile = body.avatarFile;
        }

        const parsed = v.safeParse(ApplyFriendSchema, {
          name,
          description,
          siteUrl: siteUrlRaw,
          avatarUrl: avatarFile ? "/blob/pending" : avatarUrlRaw,
          rssUrl: rssUrlRaw,
          turnstileToken,
        });
        if (!parsed.success) {
          return validationErrorResponse(c, "friends.invalidApplyPayload", parsed.issues);
        }
        name = parsed.output.name;
        description = parsed.output.description;
        siteUrlRaw = parsed.output.siteUrl;
        rssUrlRaw = parsed.output.rssUrl ?? null;
        turnstileToken = parsed.output.turnstileToken;
      } else {
        let jsonBody: unknown;
        try {
          jsonBody = await c.req.json();
        } catch {
          throw new AppError("VALIDATION_ERROR", 400, "friends.invalidApplyPayload");
        }
        const parsed = v.safeParse(ApplyFriendSchema, jsonBody);
        if (!parsed.success) {
          return validationErrorResponse(c, "friends.invalidApplyPayload", parsed.issues);
        }
        name = parsed.output.name;
        description = parsed.output.description;
        siteUrlRaw = parsed.output.siteUrl;
        avatarUrlRaw = parsed.output.avatarUrl;
        rssUrlRaw = parsed.output.rssUrl ?? null;
        turnstileToken = parsed.output.turnstileToken;
      }

      const siteUrl = validateHttpUrl(siteUrlRaw);
      const rssUrl = rssUrlRaw ? validateHttpUrl(rssUrlRaw) : null;
      const isAdmin = user?.role === "admin";

      const settingKeys = [
        SETTING_KEYS.TURNSTILE_PUBLIC,
        SETTING_KEYS.TURNSTILE_SECRET,
        BLOG_SETTING_KEYS.FRIENDS_CONFIG,
        SETTING_KEYS.WEBHOOK_CONFIG,
        ...(avatarFile ? [SETTING_KEYS.STORAGE_S3] : []),
      ];
      const settingsRes = await db
        .prepare(
          `SELECT key, value_json FROM site_settings WHERE key IN (${settingKeys.map(() => "?").join(", ")})`,
        )
        .bind(...settingKeys)
        .all<{ key: string; value_json: string }>();
      const settingsMap = new Map((settingsRes.results ?? []).map((r) => [r.key, r.value_json]));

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
            turnstileToken,
            c.req.header("CF-Connecting-IP") ?? undefined,
          );
        }
      }

      const uploaded = avatarFile
        ? ((await emit?.bail(
            "media:store-image" as never,
            {
              context: c,
              file: avatarFile,
              uploaderId: user?.id ?? null,
              options: {
                preloadedS3Cfg: safeJsonParse<StoredStorageConfig>(
                  settingsMap.get(SETTING_KEYS.STORAGE_S3),
                  DEFAULT_STORAGE_S3,
                ),
                deferDbInsert: true,
                maxBytes: MAX_PUBLIC_AVATAR_BYTES,
                verifyMagicBytes: true,
              },
            } as never,
          )) as { asset: MediaAssetDTO; insertStmt: D1PreparedStatement } | undefined)
        : null;
      if (avatarFile && !uploaded) {
        throw new AppError("MODULE_DISABLED", 403, "common.moduleDisabled", {
          params: { featureId: "media" },
        });
      }
      const avatarUrl = uploaded ? uploaded.asset.url : validateAvatarUrl(avatarUrlRaw);

      const friendsCfg = safeJsonParse<StoredFriendsConfig>(
        settingsMap.get(BLOG_SETTING_KEYS.FRIENDS_CONFIG),
        { autoAccept: false },
      );
      const status = friendsCfg.autoAccept ? "approved" : "pending";
      const nowIso = new Date().toISOString();
      const rankKey = await resolveNextAppendRankKey(db);

      const writeStmts: D1PreparedStatement[] = [];
      if (uploaded) {
        writeStmts.push(uploaded.insertStmt);
      }
      const friendInsertIdx = writeStmts.length;
      writeStmts.push(
        prepInsert(
          db,
          "friends",
          {
            name,
            description,
            avatar_url: avatarUrl,
            site_url: siteUrl,
            rss_url: rssUrl,
            user_id: user?.id ?? null,
            status,
            health_status: "unknown",
            sort_order: 0,
            ...(rankKey !== null ? { rank_key: rankKey } : {}),
            created_at: nowIso,
            updated_at: nowIso,
          },
          { returning: true },
        ),
      );
      if (status === "approved") {
        writeStmts.push(prepareCacheEpochBumpStatement(db, nowIso));
      }

      const writeResults = await db.batch(writeStmts);
      const row = writeResults[friendInsertIdx]?.results?.[0] as TableRow<"friends">;

      const dto = toFriendDto(row);
      if (resolveTaskQueue(c.env)) {
        const siteOrigin = c.env.SITE_ORIGIN?.trim() || new URL(c.req.url).origin;
        await enqueueTask(c.env, {
          type: "notifications:dispatch",
          data: { event: "friend.applied", siteOrigin, payload: { friend: dto } },
        }).catch(() => {});
      }

      setCacheScope(c, status === "approved" ? "friends" : "none");
      return c.json({ friend: dto }, 201);
    },
  );

  return app;
}
