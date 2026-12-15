import {
  type CreatePatResponse,
  CreatePatSchema,
  type InferOutput,
  type PatDTO,
} from "@openrin/contracts";
import { isAdmin } from "@openrin/core";
import { deleteRow, findMany, findOne, insertRow, queryOne, sql, type TableRow } from "@openrin/db";
import { generateOpaqueToken, sha256Hex } from "../crypto.ts";
import type { ServerEnv } from "../env.ts";
import { AppError, validateJson } from "../errors.ts";
import { requireAuth } from "../middleware/auth.ts";
import { Router } from "../router.ts";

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

    const duplicate = await queryOne<{ id: number }>(
      db,
      sql`SELECT id FROM api_tokens WHERE user_id = ${user.id} AND lower(trim(name)) = ${input.name.toLowerCase()} LIMIT 1`,
    );
    if (duplicate) {
      throw new AppError("CONFLICT", 409, "tokens.nameExists", {
        params: { name: input.name },
      });
    }

    const rawToken = `rin_pat_${generateOpaqueToken(24)}`;
    const prefix = rawToken.slice(0, 14);
    const tokenHash = await sha256Hex(rawToken);
    const expiresAt = input.expiresInDays
      ? new Date(Date.now() + input.expiresInDays * 86_400_000).toISOString()
      : null;

    const row = await insertRow(db, "api_tokens", {
      user_id: user.id,
      name: input.name,
      token_hash: tokenHash,
      prefix,
      scopes_json: JSON.stringify(input.scopes),
      expires_at: expiresAt,
      created_at: new Date().toISOString(),
    });

    const payload: CreatePatResponse = {
      pat: toPatDto(row),
      token: rawToken,
    };
    return c.json(payload, 201);
  });

  app.delete("/:id", async (c) => {
    const user = c.get("user")!;
    const id = Number.parseInt(c.req.param("id"), 10);
    if (!Number.isFinite(id)) {
      throw new AppError("BAD_REQUEST", 400, "tokens.invalidId");
    }

    const db = c.get("db");
    const token = await findOne(db, "api_tokens", { id });
    if (!token) {
      throw new AppError("NOT_FOUND", 404, "tokens.notFound");
    }

    if (token.user_id !== user.id && !isAdmin(user.role)) {
      throw new AppError("FORBIDDEN", 403, "tokens.cannotDeleteOther");
    }

    await deleteRow(db, "api_tokens", { id });
    return c.json({ ok: true });
  });

  return app;
}
