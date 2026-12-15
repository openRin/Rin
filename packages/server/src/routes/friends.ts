import {
  AdminFriendSchema,
  ApplyFriendSchema,
  type FriendDTO,
  type FriendStatus,
  type InferOutput,
  UpdateFriendSchema,
  v,
} from "@openrin/contracts";
import {
  bumpCacheEpoch,
  dispatchWebhook,
  fetchFriendsPageFast,
  readSetting,
  SETTING_KEYS,
} from "@openrin/core";
import { deleteRow, findMany, findOne, insertRow, type TableRow, updateRow } from "@openrin/db";
import type { ServerEnv } from "../env.ts";
import { AppError, validateJson, validationErrorResponse } from "../errors.ts";
import { checkAllFriendsHealth } from "../friends-health.ts";
import { storeUploadedImage } from "../media-upload.ts";
import { requirePermission } from "../middleware/auth.ts";
import { requireFeature } from "../middleware/feature.ts";
import { rateLimit } from "../middleware/rate-limit.ts";
import { Router } from "../router.ts";
import { enqueueOrRunTask, type WaitUntilContext } from "../runtime.ts";
import { verifyTurnstileIfEnabled } from "../turnstile.ts";
import type { StoredFriendsConfig, StoredWebhookConfig } from "./admin-settings.ts";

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

export function createPublicFriendsRoutes() {
  const app = new Router<ServerEnv>();
  app.use("*", requireFeature("friends"));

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

      await verifyTurnstileIfEnabled(
        db,
        turnstileToken,
        c.req.header("CF-Connecting-IP") ?? undefined,
        user?.role === "admin",
      );

      const siteUrl = validateHttpUrl(siteUrlRaw);
      const rssUrl = rssUrlRaw ? validateHttpUrl(rssUrlRaw) : null;
      const avatarUrl = avatarFile
        ? (await storeUploadedImage(c, avatarFile, user?.id ?? null)).url
        : validateAvatarUrl(avatarUrlRaw);

      const friendsCfg = await readSetting<StoredFriendsConfig>(db, SETTING_KEYS.FRIENDS_CONFIG, {
        autoAccept: false,
      });
      const status = friendsCfg.autoAccept ? "approved" : "pending";
      const nowIso = new Date().toISOString();

      const row = await insertRow(db, "friends", {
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
      });

      const dto = toFriendDto(row);
      const webhookCfg = await readSetting<StoredWebhookConfig>(db, SETTING_KEYS.WEBHOOK_CONFIG, {
        url: "",
        secret: "",
      });
      if (webhookCfg.url) {
        let execCtx: WaitUntilContext | undefined;
        try {
          execCtx = c.executionCtx;
        } catch {
          execCtx = undefined;
        }
        await enqueueOrRunTask(
          c.env,
          execCtx,
          {
            type: "webhook",
            data: { event: "friend.applied", payload: { friend: dto } },
          },
          async (task) => {
            await dispatchWebhook(
              webhookCfg,
              String(task.data.event ?? "friend.applied"),
              (task.data.payload as Record<string, unknown>) ?? {},
            );
          },
        );
      }

      if (status === "approved") {
        await bumpCacheEpoch(db);
      }

      return c.json({ friend: dto }, 201);
    },
  );

  return app;
}

export function createAdminFriendsRoutes() {
  const app = new Router<ServerEnv>();
  app.use("*", requirePermission("friends:manage"));
  app.use("*", requireFeature("friends"));

  app.get("/", async (c) => {
    const rows = await findMany(c.get("db"), "friends", {
      orderBy: "sort_order ASC, created_at DESC, id DESC",
    });
    return c.json({ items: rows.map(toFriendDto) });
  });

  app.post("/", validateJson(AdminFriendSchema, "friends.invalidPayload"), async (c) => {
    const db = c.get("db");
    const input = c.req.valid<InferOutput<typeof AdminFriendSchema>>("json");
    const siteUrl = validateHttpUrl(input.siteUrl);
    const avatarUrl = validateAvatarUrl(input.avatarUrl);
    const rssUrl = input.rssUrl?.trim() ? validateHttpUrl(input.rssUrl.trim()) : null;
    const nowIso = new Date().toISOString();

    const row = await insertRow(db, "friends", {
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
    });

    const cacheEpoch = await bumpCacheEpoch(db);
    return c.json({ friend: toFriendDto(row), cacheEpoch }, 201);
  });

  app.post("/check-health", async (c) => {
    const db = c.get("db");
    const results = await checkAllFriendsHealth(db);
    return c.json({ checked: results.length, results });
  });

  app.patch("/:id", validateJson(UpdateFriendSchema, "friends.invalidUpdatePayload"), async (c) => {
    const id = Number.parseInt(c.req.param("id"), 10);
    if (!Number.isFinite(id)) {
      throw new AppError("BAD_REQUEST", 400, "friends.invalidId");
    }

    const db = c.get("db");
    const input = c.req.valid<InferOutput<typeof UpdateFriendSchema>>("json");
    const existing = await findOne(db, "friends", { id });
    if (!existing) {
      throw new AppError("NOT_FOUND", 404, "friends.notFound");
    }

    const updated = await updateRow(
      db,
      "friends",
      {
        updated_at: new Date().toISOString(),
        name: input.name,
        description: input.description,
        avatar_url: input.avatarUrl !== undefined ? validateAvatarUrl(input.avatarUrl) : undefined,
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
    );
    const cacheEpoch = await bumpCacheEpoch(db);
    return c.json({ friend: toFriendDto(updated!), cacheEpoch });
  });

  app.delete("/:id", async (c) => {
    const id = Number.parseInt(c.req.param("id"), 10);
    if (!Number.isFinite(id)) {
      throw new AppError("BAD_REQUEST", 400, "friends.invalidId");
    }

    const db = c.get("db");
    const deleted = await deleteRow(db, "friends", { id });
    if (!deleted) {
      throw new AppError("NOT_FOUND", 404, "friends.notFound");
    }

    const cacheEpoch = await bumpCacheEpoch(db);
    return c.json({ ok: true, cacheEpoch });
  });

  return app;
}
