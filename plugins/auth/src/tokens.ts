import {
  type BatchTokensResponse,
  BatchTokensSchema,
  type CreatePatResponse,
  CreatePatSchema,
  type InferOutput,
  type PatDTO,
} from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import { isAdmin } from "@openrin/core";
import { chunkArray, findMany, type TableRow } from "@openrin/db";
import type { ServerEnv } from "@openrin/server";
import { invalidateAuthCache, requireAuth } from "@openrin/server/auth";
import { cacheScopeMiddleware } from "@openrin/server/cache-scope";
import { generateOpaqueToken, sha256Hex } from "@openrin/server/crypto";
import { AppError, validateJson } from "@openrin/server/errors";
import { parseIdParam } from "@openrin/server/utils";

function toPatDto(row: TableRow<"api_tokens">): PatDTO {
  let scopes: string[] = ["*"];
  try {
    const parsed = JSON.parse(row.scopes_json);
    if (Array.isArray(parsed)) {
      scopes = parsed.filter((item): item is string => typeof item === "string");
    }
  } catch {
    scopes = ["*"];
  }
  return {
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    scopes,
    lastUsedAt: row.last_used_at,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
  };
}

export function createTokenRoutes() {
  const app = new Router<ServerEnv>();
  app.use("*", requireAuth);
  app.use("*", cacheScopeMiddleware("none"));

  app.get("/", async (c) => {
    const user = c.get("user")!;
    const rows = await findMany(c.get("db"), "api_tokens", {
      where: { user_id: user.id },
      orderBy: "id DESC",
    });

    return c.json({ items: rows.map(toPatDto) });
  });

  app.post("/", validateJson(CreatePatSchema, "tokens.invalidPayload"), async (c) => {
    const user = c.get("user")!;
    const input = c.req.valid<InferOutput<typeof CreatePatSchema>>("json");
    const db = c.get("db");

    const rawToken = `rin_pat_${generateOpaqueToken(24)}`;
    const prefix = rawToken.slice(0, 14);
    const tokenHash = await sha256Hex(rawToken);
    const expiresAt = input.expiresInDays
      ? new Date(Date.now() + input.expiresInDays * 86_400_000).toISOString()
      : null;
    const nowIso = new Date().toISOString();
    const normalizedName = input.name.trim().toLowerCase();

    const insertResult = await db
      .prepare(
        "INSERT INTO api_tokens (user_id, name, token_hash, prefix, scopes_json, expires_at, created_at) SELECT ?, ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM api_tokens WHERE user_id = ? AND lower(trim(name)) = ?) RETURNING *",
      )
      .bind(
        user.id,
        input.name,
        tokenHash,
        prefix,
        JSON.stringify(input.scopes),
        expiresAt,
        nowIso,
        user.id,
        normalizedName,
      )
      .all<TableRow<"api_tokens">>();

    const row = insertResult.results?.[0];
    if (!row) {
      throw new AppError("CONFLICT", 409, "tokens.nameExists", {
        params: { name: input.name },
      });
    }

    const payload: CreatePatResponse = {
      pat: toPatDto(row),
      token: rawToken,
    };
    return c.json(payload, 201);
  });

  app.post("/batch", validateJson(BatchTokensSchema, "tokens.invalidBatchPayload"), async (c) => {
    const user = c.get("user")!;
    const rawDb = c.get("rawDb");
    const input = c.req.valid<InferOutput<typeof BatchTokensSchema>>("json");
    const uniqueIds = [...new Set(input.ids)];
    const admin = isAdmin(user.role);
    const chunks = chunkArray(uniqueIds, 80);
    const ownerClause = admin ? "" : " AND user_id = ?";

    const deleteStmts = chunks.map((chunk) => {
      const placeholders = chunk.map(() => "?").join(", ");
      const args = admin ? chunk : [...chunk, user.id];
      return rawDb
        .prepare(`DELETE FROM api_tokens WHERE id IN (${placeholders})${ownerClause} RETURNING id`)
        .bind(...args);
    });

    const batchResults = await rawDb.batch(deleteStmts);
    invalidateAuthCache(c.env.DB);
    const affectedIds: number[] = [];
    for (const res of batchResults) {
      for (const row of (res.results ?? []) as Array<{ id?: number }>) {
        if (typeof row.id === "number") affectedIds.push(row.id);
      }
    }

    return c.json({
      ok: true,
      action: input.action,
      affectedCount: affectedIds.length,
      affectedIds,
    } satisfies BatchTokensResponse);
  });

  app.delete("/:id", async (c) => {
    const user = c.get("user")!;
    const id = parseIdParam(c, "id", "tokens.invalidId");

    const db = c.get("db");
    if (isAdmin(user.role)) {
      const deleted = await db
        .prepare("DELETE FROM api_tokens WHERE id = ? RETURNING id")
        .bind(id)
        .all<{ id: number }>();
      if (!deleted.results?.[0]?.id) {
        throw new AppError("NOT_FOUND", 404, "tokens.notFound");
      }
      invalidateAuthCache(c.env.DB);
      return c.json({ ok: true });
    }

    const batchResults = await db.batch([
      db.prepare("SELECT user_id FROM api_tokens WHERE id = ? LIMIT 1").bind(id),
      db
        .prepare("DELETE FROM api_tokens WHERE id = ? AND user_id = ? RETURNING id")
        .bind(id, user.id),
    ]);
    const existing = batchResults[0]?.results?.[0] as { user_id: number } | undefined;
    if (!existing) {
      throw new AppError("NOT_FOUND", 404, "tokens.notFound");
    }
    if (!(batchResults[1]?.results?.[0] as { id: number } | undefined)?.id) {
      throw new AppError("FORBIDDEN", 403, "tokens.cannotDeleteOther");
    }

    invalidateAuthCache(c.env.DB);
    return c.json({ ok: true });
  });

  return app;
}
