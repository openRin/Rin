import {
  CreateUserSchema,
  type InferOutput,
  type Role,
  UpdateUserSchema,
  type UserDTO,
  type UserStatus,
  type UsersListResponse,
} from "@openrin/contracts";
import { bumpCacheEpoch } from "@openrin/core";
import {
  deleteRow,
  findMany,
  findOne,
  insertRow,
  queryOne,
  sql,
  type TableRow,
  updateRow,
} from "@openrin/db";
import { hashPassword } from "../crypto.ts";
import type { ServerEnv } from "../env.ts";
import { AppError, validateJson } from "../errors.ts";
import { requirePermission } from "../middleware/auth.ts";
import { Router } from "../router.ts";

function toUserDto(row: TableRow<"users">): UserDTO {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    email: row.email,
    avatarUrl: row.avatar_url,
    role: row.role as Role,
    status: row.status as UserStatus,
    createdAt: row.created_at,
  };
}

async function countActiveAdmins(db: D1Database): Promise<number> {
  const row = await queryOne<{ count: number }>(
    db,
    sql`SELECT COUNT(*) AS count FROM users WHERE role = 'admin' AND status = 'active'`,
  );
  return Number(row?.count ?? 0);
}

export function createUserRoutes() {
  const app = new Router<ServerEnv>();
  app.use("*", requirePermission("users:manage"));

  app.get("/", async (c) => {
    const rows = await findMany(c.get("db"), "users", { orderBy: "id ASC" });
    const body: UsersListResponse = { items: rows.map(toUserDto) };
    return c.json(body);
  });

  app.post("/", validateJson(CreateUserSchema, "users.invalidCreatePayload"), async (c) => {
    const db = c.get("db");
    const input = c.req.valid<InferOutput<typeof CreateUserSchema>>("json");

    const existing = await findOne(db, "users", { username: input.username });
    if (existing) {
      throw new AppError("CONFLICT", 409, "users.usernameExists", {
        params: { username: input.username },
      });
    }

    const nowIso = new Date().toISOString();
    const created = await insertRow(db, "users", {
      username: input.username,
      display_name: input.displayName || input.username,
      email: input.email ?? null,
      avatar_url: input.avatarUrl ?? null,
      password_hash: await hashPassword(input.password),
      role: input.role,
      status: "active",
      created_at: nowIso,
      updated_at: nowIso,
    });

    return c.json({ user: toUserDto(created) }, 201);
  });

  app.patch("/:id", validateJson(UpdateUserSchema, "users.invalidUpdatePayload"), async (c) => {
    const id = Number.parseInt(c.req.param("id"), 10);
    if (!Number.isFinite(id)) {
      throw new AppError("BAD_REQUEST", 400, "users.invalidId");
    }

    const db = c.get("db");
    const target = await findOne(db, "users", { id });
    if (!target) {
      throw new AppError("NOT_FOUND", 404, "users.notFound");
    }

    const input = c.req.valid<InferOutput<typeof UpdateUserSchema>>("json");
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

    let nextAvatarUrl: string | null | undefined;
    if (input.avatarUrl !== undefined) {
      const trimmedAvatar = input.avatarUrl?.trim() ?? "";
      if (!trimmedAvatar) {
        nextAvatarUrl = null;
      } else if (trimmedAvatar.startsWith("/blob/") || /^https?:\/\//i.test(trimmedAvatar)) {
        nextAvatarUrl = trimmedAvatar;
      } else {
        throw new AppError("VALIDATION_ERROR", 400, "users.invalidAvatarUrl");
      }
    }

    const updated = await updateRow(
      db,
      "users",
      {
        updated_at: new Date().toISOString(),
        display_name: input.displayName,
        email: input.email === "" ? null : input.email,
        avatar_url: nextAvatarUrl,
        role: input.role,
        status: input.status,
        password_hash:
          input.password !== undefined ? await hashPassword(input.password) : undefined,
      },
      { id },
    );

    let cacheEpoch: number | undefined;
    if (
      (input.displayName !== undefined && input.displayName !== target.display_name) ||
      (input.avatarUrl !== undefined && nextAvatarUrl !== target.avatar_url)
    ) {
      cacheEpoch = await bumpCacheEpoch(db);
    }

    return c.json({ user: toUserDto(updated!), cacheEpoch });
  });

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
    const target = await findOne(db, "users", { id });
    if (!target) {
      throw new AppError("NOT_FOUND", 404, "users.notFound");
    }

    if (target.role === "admin" && target.status === "active") {
      const activeAdmins = await countActiveAdmins(db);
      if (activeAdmins <= 1) {
        throw new AppError("BAD_REQUEST", 400, "users.cannotDeleteLastAdmin");
      }
    }

    const ownedEntry = await findOne(db, "entries", { author_id: id });
    if (ownedEntry) {
      throw new AppError("CONFLICT", 409, "users.cannotDeleteOwner");
    }

    await deleteRow(db, "users", { id });
    return c.json({ ok: true });
  });

  return app;
}
