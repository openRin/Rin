import { vValidator } from "@hono/valibot-validator";
import {
  AdminFriendSchema,
  ApplyFriendSchema,
  type FriendDTO,
  UpdateFriendSchema,
} from "@rin/contracts";
import {
  bumpCacheEpoch,
  DirectDataProvider,
  dispatchWebhook,
  readSetting,
  SETTING_KEYS,
} from "@rin/core";
import { friends } from "@rin/db";
import { desc, eq } from "drizzle-orm";
import { Hono } from "hono";
import type { ServerEnv } from "../env.ts";
import { AppError, errorPayload } from "../errors.ts";
import { checkAllFriendsHealth } from "../friends-health.ts";
import { requirePermission } from "../middleware/auth.ts";
import { requireFeature } from "../middleware/feature.ts";
import { enqueueOrRunTask, type WaitUntilContext } from "../runtime.ts";
import { verifyTurnstileIfEnabled } from "../turnstile.ts";
import type { StoredFriendsConfig, StoredWebhookConfig } from "./admin-settings.ts";

function toFriendDto(row: typeof friends.$inferSelect): FriendDTO {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    avatarUrl: row.avatarUrl,
    siteUrl: row.siteUrl,
    rssUrl: row.rssUrl,
    status: row.status,
    healthStatus: row.healthStatus,
    lastCheckedAt: row.lastCheckedAt,
    sortOrder: row.sortOrder,
    createdAt: row.createdAt,
  };
}

function validateHttpUrl(raw: string): string {
  const parsed = new URL(raw);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new AppError("VALIDATION_ERROR", 400, "Only http/https URLs are allowed");
  }
  return parsed.toString();
}

export function createPublicFriendsRoutes() {
  const app = new Hono<ServerEnv>();
  app.use("*", requireFeature("friends"));

  app.get("/", async (c) => {
    const provider = new DirectDataProvider(c.get("db"));
    const items = await provider.listApprovedFriends();
    return c.json({ items });
  });

  app.post(
    "/apply",
    vValidator("json", ApplyFriendSchema, (result, c) => {
      if (!result.success) {
        return c.json(
          errorPayload("VALIDATION_ERROR", "Invalid friend link application", result.issues),
          400,
        );
      }
    }),
    async (c) => {
      const db = c.get("db");
      const input = c.req.valid("json");
      const user = c.get("user");

      await verifyTurnstileIfEnabled(
        db,
        input.turnstileToken,
        c.req.header("CF-Connecting-IP") ?? undefined,
        user?.role === "admin",
      );
      const friendsCfg = await readSetting<StoredFriendsConfig>(db, SETTING_KEYS.FRIENDS_CONFIG, {
        autoAccept: false,
      });

      const siteUrl = validateHttpUrl(input.siteUrl);
      const avatarUrl = validateHttpUrl(input.avatarUrl);
      const rssUrl = input.rssUrl ? validateHttpUrl(input.rssUrl) : null;
      const status = friendsCfg.autoAccept ? "approved" : "pending";
      const nowIso = new Date().toISOString();

      const inserted = await db
        .insert(friends)
        .values({
          name: input.name,
          description: input.description,
          avatarUrl,
          siteUrl,
          rssUrl,
          userId: user?.id ?? null,
          status,
          healthStatus: "unknown",
          sortOrder: 0,
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .returning();

      const row = inserted[0];
      if (!row) {
        throw new AppError("INTERNAL_ERROR", 500, "Failed to submit friend application");
      }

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
  const app = new Hono<ServerEnv>();
  app.use("*", requirePermission("friends:manage"));
  app.use("*", requireFeature("friends"));

  app.get("/", async (c) => {
    const db = c.get("db");
    const rows = await db
      .select()
      .from(friends)
      .orderBy(friends.sortOrder, desc(friends.createdAt), desc(friends.id));
    return c.json({ items: rows.map(toFriendDto) });
  });

  app.post(
    "/",
    vValidator("json", AdminFriendSchema, (result, c) => {
      if (!result.success) {
        return c.json(
          errorPayload("VALIDATION_ERROR", "Invalid friend payload", result.issues),
          400,
        );
      }
    }),
    async (c) => {
      const db = c.get("db");
      const input = c.req.valid("json");
      const siteUrl = validateHttpUrl(input.siteUrl);
      const avatarUrl = validateHttpUrl(input.avatarUrl);
      const rssUrl = input.rssUrl?.trim() ? validateHttpUrl(input.rssUrl.trim()) : null;
      const nowIso = new Date().toISOString();

      const inserted = await db
        .insert(friends)
        .values({
          name: input.name,
          description: input.description,
          avatarUrl,
          siteUrl,
          rssUrl,
          status: input.status,
          sortOrder: input.sortOrder,
          healthStatus: "unknown",
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .returning();

      const row = inserted[0];
      if (!row) {
        throw new AppError("INTERNAL_ERROR", 500, "Failed to create friend");
      }

      const cacheEpoch = await bumpCacheEpoch(db);
      return c.json({ friend: toFriendDto(row), cacheEpoch }, 201);
    },
  );

  app.post("/check-health", async (c) => {
    const db = c.get("db");
    const results = await checkAllFriendsHealth(db);
    return c.json({ checked: results.length, results });
  });

  app.patch(
    "/:id",
    vValidator("json", UpdateFriendSchema, (result, c) => {
      if (!result.success) {
        return c.json(
          errorPayload("VALIDATION_ERROR", "Invalid friend update", result.issues),
          400,
        );
      }
    }),
    async (c) => {
      const id = Number.parseInt(c.req.param("id"), 10);
      if (!Number.isFinite(id)) {
        throw new AppError("BAD_REQUEST", 400, "Invalid friend ID");
      }

      const db = c.get("db");
      const input = c.req.valid("json");
      const existing = (await db.select().from(friends).where(eq(friends.id, id)).limit(1))[0];
      if (!existing) {
        throw new AppError("NOT_FOUND", 404, "Friend not found");
      }

      const updates: Partial<typeof friends.$inferInsert> = {
        updatedAt: new Date().toISOString(),
      };
      if (input.name !== undefined) updates.name = input.name;
      if (input.description !== undefined) updates.description = input.description;
      if (input.avatarUrl !== undefined) updates.avatarUrl = validateHttpUrl(input.avatarUrl);
      if (input.siteUrl !== undefined) updates.siteUrl = validateHttpUrl(input.siteUrl);
      if (input.rssUrl !== undefined) {
        updates.rssUrl = input.rssUrl?.trim() ? validateHttpUrl(input.rssUrl.trim()) : null;
      }
      if (input.status !== undefined) updates.status = input.status;
      if (input.sortOrder !== undefined) updates.sortOrder = input.sortOrder;

      const updated = await db.update(friends).set(updates).where(eq(friends.id, id)).returning();
      const cacheEpoch = await bumpCacheEpoch(db);
      return c.json({ friend: toFriendDto(updated[0]!), cacheEpoch });
    },
  );

  app.delete("/:id", async (c) => {
    const id = Number.parseInt(c.req.param("id"), 10);
    if (!Number.isFinite(id)) {
      throw new AppError("BAD_REQUEST", 400, "Invalid friend ID");
    }

    const db = c.get("db");
    const deleted = await db.delete(friends).where(eq(friends.id, id)).returning();
    if (!deleted[0]) {
      throw new AppError("NOT_FOUND", 404, "Friend not found");
    }

    const cacheEpoch = await bumpCacheEpoch(db);
    return c.json({ ok: true, cacheEpoch });
  });

  return app;
}
