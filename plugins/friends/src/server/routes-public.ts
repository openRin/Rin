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
import { MAX_FRIEND_AVATAR_BYTES } from "./friends-avatar-ops.ts";
import {
  computeNextAppendRankKey,
  isMissingRankKeyError,
  NEXT_APPEND_RANK_KEY_SQL,
} from "./friends-reorder.ts";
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

export function createPublicFriendsRoutes(
  getTurnstile?: () => TurnstileService | undefined,
  emit?: PluginRuntimeContext["emit"],
) {
  const app = new Router<ServerEnv>();

  app.get("/", async (c) => {
    const { friends: items } = await fetchFriendsPageFast(c.get("db"), undefined, null, {
      includeSite: false,
      includeNotice: false,
    });
    return c.json({ items });
  });

  app.post(
    "/apply",
    rateLimit({ scope: "friends:apply", limit: 15, windowSec: 60, skipAdmin: true }),
    async (c) => {
      const db = c.get("db");
      const user = c.get("user");
      const isMultipart = (c.req.header("content-type") ?? "").includes("multipart/form-data");

      let candidate: unknown;
      let avatarFile: File | null = null;
      if (isMultipart) {
        const contentLength = Number.parseInt(c.req.header("content-length") ?? "", 10);
        if (
          Number.isFinite(contentLength) &&
          contentLength > MAX_FRIEND_AVATAR_BYTES + 256 * 1024
        ) {
          throw new AppError("VALIDATION_ERROR", 400, "media.fileSizeRange");
        }
        const body = await c.req.parseBody();
        const strField = (val: unknown) => (typeof val === "string" ? val.trim() : "");
        if (body.avatarFile instanceof File && body.avatarFile.size > 0) {
          avatarFile = body.avatarFile;
        }
        candidate = {
          name: strField(body.name),
          description: strField(body.description),
          siteUrl: strField(body.siteUrl),
          avatarUrl: avatarFile ? "/blob/pending" : strField(body.avatarUrl),
          rssUrl: strField(body.rssUrl) || null,
          turnstileToken: strField(body.turnstileToken),
        };
      } else {
        try {
          candidate = await c.req.json();
        } catch {
          throw new AppError("VALIDATION_ERROR", 400, "friends.invalidApplyPayload");
        }
      }

      const parsed = v.safeParse(ApplyFriendSchema, candidate);
      if (!parsed.success) {
        return validationErrorResponse(c, "friends.invalidApplyPayload", parsed.issues);
      }
      const { name, description, turnstileToken } = parsed.output;
      const siteUrl = validateHttpUrl(parsed.output.siteUrl);
      const rssUrl = parsed.output.rssUrl ? validateHttpUrl(parsed.output.rssUrl) : null;
      const avatarUrlRaw = parsed.output.avatarUrl;
      const isAdmin = user?.role === "admin";

      const settingKeys = [
        SETTING_KEYS.TURNSTILE_PUBLIC,
        SETTING_KEYS.TURNSTILE_SECRET,
        BLOG_SETTING_KEYS.FRIENDS_CONFIG,
        SETTING_KEYS.WEBHOOK_CONFIG,
        ...(avatarFile ? [SETTING_KEYS.STORAGE_S3] : []),
      ];
      const settingsStmt = db
        .prepare(
          `SELECT key, value_json FROM site_settings WHERE key IN (${settingKeys.map(() => "?").join(", ")})`,
        )
        .bind(...settingKeys);
      let settingsRows: Array<{ key: string; value_json: string }>;
      let rankKey: string | null = null;
      try {
        const [settingsRes, rankRes] = await db.batch([
          settingsStmt,
          db.prepare(NEXT_APPEND_RANK_KEY_SQL),
        ]);
        settingsRows = (settingsRes?.results ?? []) as Array<{ key: string; value_json: string }>;
        const lastKey = (rankRes?.results?.[0] as { rank_key?: string } | undefined)?.rank_key;
        rankKey = computeNextAppendRankKey(lastKey);
      } catch (err) {
        if (!isMissingRankKeyError(err)) throw err;
        const settingsRes = await settingsStmt.all<{ key: string; value_json: string }>();
        settingsRows = settingsRes.results ?? [];
        rankKey = null;
      }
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
                maxBytes: MAX_FRIEND_AVATAR_BYTES,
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
