import {
  CreateUserSchema,
  type InferOutput,
  UpdateUserSchema,
  type UsersListResponse,
} from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import { parseCacheEpochFromBatchResult, prepareCacheEpochBumpStatement } from "@openrin/core";
import { findMany, prepUpdate, type TableRow } from "@openrin/db";
import type { ServerEnv } from "@openrin/server";
import { invalidateAuthCache, requirePermission } from "@openrin/server/auth";
import { cacheScopeMiddleware } from "@openrin/server/cache-scope";
import { hashPassword } from "@openrin/server/crypto";
import { AppError, validateJson } from "@openrin/server/errors";
import { parseIdParam, toUserDto } from "@openrin/server/utils";

interface UserWithAdminCountRow extends TableRow<"users"> {
  active_admins: number;
}

interface DeleteUserDiagnosticRow {
  role: string;
  status: string;
  active_admins: number;
}

export function createUserRoutes() {
  const app = new Router<ServerEnv>();
  app.use("*", requirePermission("users:manage"));
  app.use("*", cacheScopeMiddleware("none"));

  app.get("/", async (c) => {
    const rows = await findMany(c.get("db"), "users", { orderBy: "id ASC" });
    const body: UsersListResponse = { items: rows.map(toUserDto) };
    return c.json(body);
  });

  app.post("/", validateJson(CreateUserSchema, "users.invalidCreatePayload"), async (c) => {
    const db = c.get("db");
    const input = c.req.valid<InferOutput<typeof CreateUserSchema>>("json");

    const nowIso = new Date().toISOString();
    const passwordHash = await hashPassword(input.password);
    const createdResult = await db
      .prepare(
        "INSERT INTO users (username, display_name, email, avatar_url, password_hash, role, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(username) DO NOTHING RETURNING *",
      )
      .bind(
        input.username,
        input.displayName || input.username,
        input.email ?? null,
        input.avatarUrl ?? null,
        passwordHash,
        input.role,
        "active",
        nowIso,
        nowIso,
      )
      .all<TableRow<"users">>();

    const created = createdResult.results?.[0];
    if (!created) {
      throw new AppError("CONFLICT", 409, "users.usernameExists", {
        params: { username: input.username },
      });
    }

    return c.json({ user: toUserDto(created) }, 201);
  });

  app.patch("/:id", validateJson(UpdateUserSchema, "users.invalidUpdatePayload"), async (c) => {
    const id = parseIdParam(c, "id", "users.invalidId");
    const db = c.get("db");
    const input = c.req.valid<InferOutput<typeof UpdateUserSchema>>("json");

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

    const needPreRead =
      input.role !== undefined ||
      input.status !== undefined ||
      input.displayName !== undefined ||
      input.avatarUrl !== undefined;

    let target: UserWithAdminCountRow | undefined;
    if (needPreRead) {
      const targetResult = await db
        .prepare(
          "SELECT *, (SELECT COUNT(*) FROM users WHERE role = 'admin' AND status = 'active') AS active_admins FROM users WHERE id = ? LIMIT 1",
        )
        .bind(id)
        .all<UserWithAdminCountRow>();
      target = targetResult.results?.[0];
      if (!target) {
        throw new AppError("NOT_FOUND", 404, "users.notFound");
      }

      const nextRole = input.role ?? target.role;
      const nextStatus = input.status ?? target.status;
      if (
        target.role === "admin" &&
        target.status === "active" &&
        (nextRole !== "admin" || nextStatus !== "active") &&
        Number(target.active_admins ?? 0) <= 1
      ) {
        throw new AppError("BAD_REQUEST", 400, "users.cannotDowngradeLastAdmin");
      }
    }

    const nowIso = new Date().toISOString();
    const shouldBumpEpoch = Boolean(
      target &&
        ((input.displayName !== undefined && input.displayName !== target.display_name) ||
          (input.avatarUrl !== undefined && nextAvatarUrl !== target.avatar_url)),
    );
    const passwordHash =
      input.password !== undefined ? await hashPassword(input.password) : undefined;

    const batchResults = await db.batch([
      prepUpdate(
        db,
        "users",
        {
          updated_at: nowIso,
          display_name: input.displayName,
          email: input.email === "" ? null : input.email,
          avatar_url: nextAvatarUrl,
          role: input.role,
          status: input.status,
          password_hash: passwordHash,
        },
        { id },
        { returning: true },
      ),
      ...(shouldBumpEpoch ? [prepareCacheEpochBumpStatement(db, nowIso)] : []),
    ]);

    const updated = batchResults[0]?.results?.[0] as TableRow<"users"> | undefined;
    if (!updated) {
      throw new AppError("NOT_FOUND", 404, "users.notFound");
    }
    invalidateAuthCache(c.env.DB);

    const cacheEpoch = shouldBumpEpoch
      ? parseCacheEpochFromBatchResult(batchResults[1])
      : undefined;

    return c.json({ user: toUserDto(updated), cacheEpoch });
  });

  app.delete("/:id", async (c) => {
    const actor = c.get("user")!;
    const id = parseIdParam(c, "id", "users.invalidId");

    if (actor.id === id) {
      throw new AppError("BAD_REQUEST", 400, "users.cannotDeleteSelf");
    }

    const db = c.get("db");
    const targetRes = await db
      .prepare(
        "SELECT u.role, u.status, (SELECT COUNT(*) FROM users WHERE role = 'admin' AND status = 'active') AS active_admins FROM users u WHERE u.id = ? LIMIT 1",
      )
      .bind(id)
      .all<DeleteUserDiagnosticRow>();
    const target = targetRes.results?.[0];
    if (!target) {
      throw new AppError("NOT_FOUND", 404, "users.notFound");
    }
    if (
      target.role === "admin" &&
      target.status === "active" &&
      Number(target.active_admins ?? 0) <= 1
    ) {
      throw new AppError("BAD_REQUEST", 400, "users.cannotDeleteLastAdmin");
    }

    const host = c.get("pluginHost");
    if (host) {
      const block = await host.kernel.events.bail("user:before-delete", {
        userId: id,
        db: c.get("rawDb"),
      });
      if (block && typeof block === "object" && "blocked" in block && block.blocked) {
        const rawMsgKey = (block as Record<string, unknown>).messageKey;
        const messageKey = typeof rawMsgKey === "string" ? rawMsgKey : "users.cannotDeleteOwner";
        throw new AppError("CONFLICT", 409, messageKey);
      }
    }

    const deletedResult = await db
      .prepare(
        "DELETE FROM users WHERE id = ? AND NOT (role = 'admin' AND status = 'active' AND (SELECT COUNT(*) FROM users WHERE role = 'admin' AND status = 'active') <= 1) RETURNING id",
      )
      .bind(id)
      .all<{ id: number }>();

    if (!deletedResult.results?.[0]?.id) {
      const diagResult = await db
        .prepare(
          "SELECT u.role, u.status, (SELECT COUNT(*) FROM users WHERE role = 'admin' AND status = 'active') AS active_admins FROM users u WHERE u.id = ? LIMIT 1",
        )
        .bind(id)
        .all<DeleteUserDiagnosticRow>();
      const diag = diagResult.results?.[0];
      if (!diag) {
        throw new AppError("NOT_FOUND", 404, "users.notFound");
      }
      if (
        diag.role === "admin" &&
        diag.status === "active" &&
        Number(diag.active_admins ?? 0) <= 1
      ) {
        throw new AppError("BAD_REQUEST", 400, "users.cannotDeleteLastAdmin");
      }
      throw new AppError("NOT_FOUND", 404, "users.notFound");
    }

    invalidateAuthCache(c.env.DB);
    return c.json({ ok: true });
  });

  return app;
}
