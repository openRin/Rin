import { vValidator } from "@hono/valibot-validator";
import {
  CreateUserSchema,
  UpdateUserSchema,
  type UserDTO,
  type UsersListResponse,
} from "@rin/contracts";
import { bumpCacheEpoch } from "@rin/core";
import { entries, users } from "@rin/db";
import { and, asc, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { hashPassword } from "../crypto.ts";
import type { ServerEnv } from "../env.ts";
import { AppError, validationErrorResponse } from "../errors.ts";
import { requirePermission } from "../middleware/auth.ts";

function toUserDto(row: typeof users.$inferSelect): UserDTO {
  return {
    id: row.id,
    username: row.username,
    displayName: row.displayName,
    email: row.email,
    avatarUrl: row.avatarUrl,
    role: row.role,
    status: row.status,
    createdAt: row.createdAt,
  };
}

async function countActiveAdmins(
  db: ReturnType<typeof import("@rin/db").createDb>,
): Promise<number> {
  const rows = await db
    .select({ count: sql<number>`count(*)` })
    .from(users)
    .where(and(eq(users.role, "admin"), eq(users.status, "active")));
  return Number(rows[0]?.count ?? 0);
}

export function createUserRoutes() {
  const app = new Hono<ServerEnv>();
  app.use("*", requirePermission("users:manage"));

  app.get("/", async (c) => {
    const rows = await c.get("db").select().from(users).orderBy(asc(users.id));
    const body: UsersListResponse = { items: rows.map(toUserDto) };
    return c.json(body);
  });

  app.post(
    "/",
    vValidator("json", CreateUserSchema, (result, c) => {
      if (!result.success) {
        return validationErrorResponse(c, "users.invalidCreatePayload", result.issues);
      }
    }),
    async (c) => {
      const db = c.get("db");
      const input = c.req.valid("json");

      const existing = await db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.username, input.username))
        .limit(1);
      if (existing.length > 0) {
        throw new AppError("CONFLICT", 409, "users.usernameExists", {
          params: { username: input.username },
        });
      }

      const inserted = await db
        .insert(users)
        .values({
          username: input.username,
          displayName: input.displayName || input.username,
          email: input.email ?? null,
          avatarUrl: input.avatarUrl ?? null,
          passwordHash: await hashPassword(input.password),
          role: input.role,
          status: "active",
        })
        .returning();

      const created = inserted[0];
      if (!created) {
        throw new AppError("INTERNAL_ERROR", 500, "users.createFailed");
      }
      return c.json({ user: toUserDto(created) }, 201);
    },
  );

  app.patch(
    "/:id",
    vValidator("json", UpdateUserSchema, (result, c) => {
      if (!result.success) {
        return validationErrorResponse(c, "users.invalidUpdatePayload", result.issues);
      }
    }),
    async (c) => {
      const id = Number.parseInt(c.req.param("id"), 10);
      if (!Number.isFinite(id)) {
        throw new AppError("BAD_REQUEST", 400, "users.invalidId");
      }

      const db = c.get("db");
      const found = await db.select().from(users).where(eq(users.id, id)).limit(1);
      const target = found[0];
      if (!target) {
        throw new AppError("NOT_FOUND", 404, "users.notFound");
      }

      const input = c.req.valid("json");
      const nextRole = input.role ?? target.role;
      const nextStatus = input.status ?? target.status;

      if (
        target.role === "admin" &&
        target.status === "active" &&
        (nextRole !== "admin" || nextStatus !== "active")
      ) {
        const activeAdmins = await countActiveAdmins(db);
        if (activeAdmins <= 1) {
          throw new AppError("BAD_REQUEST", 400, "users.cannotDowngradeLastAdmin");
        }
      }

      const updates: Partial<typeof users.$inferInsert> = {
        updatedAt: new Date().toISOString(),
      };
      if (input.displayName !== undefined) updates.displayName = input.displayName;
      if (input.email !== undefined) updates.email = input.email === "" ? null : input.email;
      if (input.avatarUrl !== undefined) {
        const trimmedAvatar = input.avatarUrl?.trim() ?? "";
        if (!trimmedAvatar) {
          updates.avatarUrl = null;
        } else if (trimmedAvatar.startsWith("/blob/") || /^https?:\/\//i.test(trimmedAvatar)) {
          updates.avatarUrl = trimmedAvatar;
        } else {
          throw new AppError("VALIDATION_ERROR", 400, "users.invalidAvatarUrl");
        }
      }
      if (input.role !== undefined) updates.role = input.role;
      if (input.status !== undefined) updates.status = input.status;
      if (input.password !== undefined) updates.passwordHash = await hashPassword(input.password);

      const updatedRows = await db.update(users).set(updates).where(eq(users.id, id)).returning();
      let cacheEpoch: number | undefined;
      if (
        (input.displayName !== undefined && input.displayName !== target.displayName) ||
        (input.avatarUrl !== undefined && updates.avatarUrl !== target.avatarUrl)
      ) {
        cacheEpoch = await bumpCacheEpoch(db);
      }

      return c.json({ user: toUserDto(updatedRows[0]!), cacheEpoch });
    },
  );

  app.delete("/:id", async (c) => {
    const actor = c.get("user")!;
    const id = Number.parseInt(c.req.param("id"), 10);
    if (!Number.isFinite(id)) {
      throw new AppError("BAD_REQUEST", 400, "users.invalidId");
    }

    if (actor.id === id) {
      throw new AppError("BAD_REQUEST", 400, "users.cannotDeleteSelf");
    }

    const db = c.get("db");
    const found = await db.select().from(users).where(eq(users.id, id)).limit(1);
    const target = found[0];
    if (!target) {
      throw new AppError("NOT_FOUND", 404, "users.notFound");
    }

    if (target.role === "admin" && target.status === "active") {
      const activeAdmins = await countActiveAdmins(db);
      if (activeAdmins <= 1) {
        throw new AppError("BAD_REQUEST", 400, "users.cannotDeleteLastAdmin");
      }
    }

    const ownedEntries = await db
      .select({ id: entries.id })
      .from(entries)
      .where(eq(entries.authorId, id))
      .limit(1);
    if (ownedEntries.length > 0) {
      throw new AppError("CONFLICT", 409, "users.cannotDeleteOwner");
    }

    await db.delete(users).where(eq(users.id, id));
    return c.json({ ok: true });
  });

  return app;
}
