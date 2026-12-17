import type { MediaAssetDTO } from "@openrin/contracts";
import {
  AdminFriendSchema,
  ApplyFriendSchema,
  type BatchFriendsResponse,
  BatchFriendsSchema,
  FRIEND_STATUSES,
  type FriendDTO,
  type FriendStatus,
  type InferOutput,
  LocalizeFriendAvatarsSchema,
  UpdateFriendSchema,
  v,
} from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import {
  parseCacheEpochFromBatchResult,
  prepareCacheEpochBumpStatement,
  SETTING_KEYS,
} from "@openrin/core";
import { chunkArray, prepDelete, prepInsert, prepUpdate, type TableRow } from "@openrin/db";
import type { PluginRuntimeContext } from "@openrin/plugin-kernel/server";
import type {
  StoredTurnstilePublic,
  TurnstileService,
} from "@openrin/plugin-turnstile/src/server.ts";
import type { ServerEnv } from "@openrin/server";
import { requirePermission } from "@openrin/server/auth";
import { resolveTaskQueue } from "@openrin/server/bindings";
import { cacheScopeMiddleware } from "@openrin/server/cache-scope";
import { AppError, validateJson, validationErrorResponse } from "@openrin/server/errors";
import { rateLimit } from "@openrin/server/rate-limit";
import {
  DEFAULT_STORAGE_S3,
  type StoredStorageConfig,
  type StoredWebhookConfig,
} from "@openrin/server/settings-store";
import { enqueueTask } from "@openrin/server/task-queue";
import { parseIdParam, parseOptionalPagination, safeJsonParse } from "@openrin/server/utils";
import { fetchFriendsPageFast } from "./fast-reader.ts";
import { localizeFriendAvatars } from "./friends-avatars.ts";
import { checkAllFriendsHealth } from "./friends-health.ts";
import type { StoredFriendsConfig } from "./settings.ts";

function toFriendDto(row: TableRow<"friends">): FriendDTO {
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
    createdAt: row.created_at,
  };
}

function validateHttpUrl(raw: string): string {
  const parsed = new URL(raw);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new AppError("VALIDATION_ERROR", 400, "friends.httpUrlOnly");
  }
  return parsed.toString();
}

function validateAvatarUrl(raw: string): string {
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
        SETTING_KEYS.FRIENDS_CONFIG,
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
        settingsMap.get(SETTING_KEYS.FRIENDS_CONFIG),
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
        await enqueueTask(c.env, {
          type: "notifications:dispatch",
          data: { event: "friend.applied", payload: { friend: dto } },
        }).catch(() => {});
      }

      return c.json({ friend: dto }, 201);
    },
  );

  return app;
}

export function createAdminFriendsRoutes(emit?: PluginRuntimeContext["emit"]) {
  const app = new Router<ServerEnv>();
  app.use("*", requirePermission("friends:manage"));
  app.use("*", cacheScopeMiddleware("friends"));

  app.get("/", async (c) => {
    const db = c.get("db");
    const statusParam = c.req.query("status");
    const validStatus = FRIEND_STATUSES.includes(statusParam as FriendStatus)
      ? (statusParam as FriendStatus)
      : null;
    const whereClause = validStatus ? " WHERE status = ?" : "";
    const bindArgs: unknown[] = validStatus ? [validStatus] : [];
    const pagination = parseOptionalPagination(c, { defaultLimit: 20, maxLimit: 100 });

    const countStmt = db
      .prepare(`SELECT COUNT(*) AS total FROM friends${whereClause}`)
      .bind(...bindArgs);
    const listStmt = db
      .prepare(
        `SELECT * FROM friends${whereClause} ORDER BY sort_order ASC, created_at DESC, id DESC${pagination ? " LIMIT ? OFFSET ?" : ""}`,
      )
      .bind(...(pagination ? [...bindArgs, pagination.limit, pagination.offset] : bindArgs));

    const [countRes, listRes] = await db.batch([countStmt, listStmt]);
    const total = Number((countRes?.results?.[0] as { total?: number } | undefined)?.total ?? 0);
    const rows = (listRes?.results ?? []) as TableRow<"friends">[];
    return c.json({ items: rows.map(toFriendDto), total });
  });

  app.post("/", validateJson(AdminFriendSchema, "friends.invalidPayload"), async (c) => {
    const db = c.get("db");
    const input = c.req.valid<InferOutput<typeof AdminFriendSchema>>("json");
    const siteUrl = validateHttpUrl(input.siteUrl);
    const avatarUrl = validateAvatarUrl(input.avatarUrl);
    const rssUrl = input.rssUrl?.trim() ? validateHttpUrl(input.rssUrl.trim()) : null;
    const nowIso = new Date().toISOString();

    const results = await db.batch([
      prepInsert(
        db,
        "friends",
        {
          name: input.name,
          description: input.description,
          avatar_url: avatarUrl,
          site_url: siteUrl,
          rss_url: rssUrl,
          status: input.status,
          sort_order: input.sortOrder,
          health_status: "unknown",
          created_at: nowIso,
          updated_at: nowIso,
        },
        { returning: true },
      ),
      prepareCacheEpochBumpStatement(db, nowIso),
    ]);

    const row = results[0]?.results?.[0] as TableRow<"friends">;
    await emit?.parallel(
      "media:sync-references" as never,
      {
        db: c.get("rawDb"),
        refKind: "friend",
        refId: row.id,
        refLabel: row.name,
        texts: [row.avatar_url],
      } as never,
    );
    const cacheEpoch = parseCacheEpochFromBatchResult(
      results[1] as D1Result<{ value_json?: string }>,
    );
    return c.json({ friend: toFriendDto(row), cacheEpoch }, 201);
  });

  app.post("/check-health", async (c) => {
    const db = c.get("db");
    const results = await checkAllFriendsHealth(db, {
      selfHost: new URL(c.req.url).hostname,
    });
    return c.json({ checked: results.length, results });
  });

  app.post("/batch", validateJson(BatchFriendsSchema, "friends.invalidBatchPayload"), async (c) => {
    const rawDb = c.get("rawDb");
    const input = c.req.valid<InferOutput<typeof BatchFriendsSchema>>("json");
    const uniqueIds = [...new Set(input.ids)];
    const chunks = chunkArray(uniqueIds, 80);
    const nowIso = new Date().toISOString();
    const epochStmt = prepareCacheEpochBumpStatement(rawDb, nowIso);

    const stmts = chunks.map((chunk) => {
      const placeholders = chunk.map(() => "?").join(", ");
      if (input.action === "delete") {
        return rawDb
          .prepare(`DELETE FROM friends WHERE id IN (${placeholders}) RETURNING id`)
          .bind(...chunk);
      }
      const status: FriendStatus = input.action === "approve" ? "approved" : "rejected";
      return rawDb
        .prepare(
          `UPDATE friends SET status = ?, updated_at = ? WHERE id IN (${placeholders}) RETURNING id`,
        )
        .bind(status, nowIso, ...chunk);
    });

    const batchResults = await rawDb.batch([...stmts, epochStmt]);
    const affectedIds: number[] = [];
    for (let i = 0; i < stmts.length; i++) {
      for (const row of (batchResults[i]?.results ?? []) as Array<{ id?: number }>) {
        if (typeof row.id === "number") affectedIds.push(row.id);
      }
    }
    const cacheEpoch = parseCacheEpochFromBatchResult(
      batchResults[batchResults.length - 1] as D1Result<{ value_json?: string }> | undefined,
    );

    return c.json({
      ok: true,
      action: input.action,
      affectedCount: affectedIds.length,
      affectedIds,
      cacheEpoch,
    } satisfies BatchFriendsResponse);
  });

  app.post(
    "/localize-avatars",
    validateJson(LocalizeFriendAvatarsSchema, "friends.invalidBatchPayload"),
    async (c) => {
      const input = c.req.valid<InferOutput<typeof LocalizeFriendAvatarsSchema>>("json");
      const result = await localizeFriendAvatars(c, input.ids, { emit });
      return c.json(result);
    },
  );

  app.patch("/:id", validateJson(UpdateFriendSchema, "friends.invalidUpdatePayload"), async (c) => {
    const id = parseIdParam(c, "id", "friends.invalidId");

    const db = c.get("db");
    const input = c.req.valid<InferOutput<typeof UpdateFriendSchema>>("json");
    const nowIso = new Date().toISOString();

    const results = await db.batch([
      prepUpdate(
        db,
        "friends",
        {
          updated_at: nowIso,
          name: input.name,
          description: input.description,
          avatar_url:
            input.avatarUrl !== undefined ? validateAvatarUrl(input.avatarUrl) : undefined,
          site_url: input.siteUrl !== undefined ? validateHttpUrl(input.siteUrl) : undefined,
          rss_url:
            input.rssUrl !== undefined
              ? input.rssUrl?.trim()
                ? validateHttpUrl(input.rssUrl.trim())
                : null
              : undefined,
          status: input.status,
          sort_order: input.sortOrder,
        },
        { id },
        { returning: true },
      ),
      prepareCacheEpochBumpStatement(db, nowIso),
    ]);
    const updated = (results[0]?.results?.[0] ?? null) as TableRow<"friends"> | null;
    if (!updated) {
      throw new AppError("NOT_FOUND", 404, "friends.notFound");
    }
    await emit?.parallel(
      "media:sync-references" as never,
      {
        db: c.get("rawDb"),
        refKind: "friend",
        refId: updated.id,
        refLabel: updated.name,
        texts: [updated.avatar_url],
      } as never,
    );
    const cacheEpoch = parseCacheEpochFromBatchResult(
      results[1] as D1Result<{ value_json?: string }>,
    );
    return c.json({ friend: toFriendDto(updated), cacheEpoch });
  });

  app.delete("/:id", async (c) => {
    const id = parseIdParam(c, "id", "friends.invalidId");

    const db = c.get("db");
    const nowIso = new Date().toISOString();
    const results = await db.batch([
      prepDelete(db, "friends", { id }, { returning: true }),
      prepareCacheEpochBumpStatement(db, nowIso),
    ]);
    const deleted = results[0]?.results?.[0];
    if (!deleted) {
      throw new AppError("NOT_FOUND", 404, "friends.notFound");
    }
    await emit?.parallel(
      "media:sync-references" as never,
      {
        db: c.get("rawDb"),
        refKind: "friend",
        refId: id,
        refLabel: "",
        texts: [],
      } as never,
    );

    const cacheEpoch = parseCacheEpochFromBatchResult(
      results[1] as D1Result<{ value_json?: string }>,
    );
    return c.json({ ok: true, cacheEpoch });
  });

  return app;
}
