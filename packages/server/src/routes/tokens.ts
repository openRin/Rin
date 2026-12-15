import { vValidator } from "@hono/valibot-validator";
import { type CreatePatResponse, CreatePatSchema, type PatDTO } from "@rin/contracts";
import { isAdmin } from "@rin/core";
import { apiTokens } from "@rin/db";
import { and, desc, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { generateOpaqueToken, sha256Hex } from "../crypto.ts";
import type { ServerEnv } from "../env.ts";
import { AppError, validationErrorResponse } from "../errors.ts";
import { requireAuth } from "../middleware/auth.ts";

function toPatDto(row: typeof apiTokens.$inferSelect): PatDTO {
  let scopes: string[] = ["*"];
  try {
    const parsed = JSON.parse(row.scopesJson);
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
    lastUsedAt: row.lastUsedAt,
    expiresAt: row.expiresAt,
    createdAt: row.createdAt,
  };
}

export function createTokenRoutes() {
  const app = new Hono<ServerEnv>();
  app.use("*", requireAuth);

  app.get("/", async (c) => {
    const user = c.get("user")!;
    const rows = await c
      .get("db")
      .select()
      .from(apiTokens)
      .where(eq(apiTokens.userId, user.id))
      .orderBy(desc(apiTokens.id));

    return c.json({ items: rows.map(toPatDto) });
  });

  app.post(
    "/",
    vValidator("json", CreatePatSchema, (result, c) => {
      if (!result.success) {
        return validationErrorResponse(c, "tokens.invalidPayload", result.issues);
      }
    }),
    async (c) => {
      const user = c.get("user")!;
      const input = c.req.valid("json");
      const db = c.get("db");

      const duplicate = await db
        .select({ id: apiTokens.id })
        .from(apiTokens)
        .where(
          and(
            eq(apiTokens.userId, user.id),
            sql`lower(trim(${apiTokens.name})) = ${input.name.toLowerCase()}`,
          ),
        )
        .limit(1);
      if (duplicate.length > 0) {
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

      const inserted = await db
        .insert(apiTokens)
        .values({
          userId: user.id,
          name: input.name,
          tokenHash,
          prefix,
          scopesJson: JSON.stringify(input.scopes),
          expiresAt,
        })
        .returning();

      const row = inserted[0];
      if (!row) {
        throw new AppError("INTERNAL_ERROR", 500, "tokens.createFailed");
      }

      const payload: CreatePatResponse = {
        pat: toPatDto(row),
        token: rawToken,
      };
      return c.json(payload, 201);
    },
  );

  app.delete("/:id", async (c) => {
    const user = c.get("user")!;
    const id = Number.parseInt(c.req.param("id"), 10);
    if (!Number.isFinite(id)) {
      throw new AppError("BAD_REQUEST", 400, "tokens.invalidId");
    }

    const db = c.get("db");
    const found = await db.select().from(apiTokens).where(eq(apiTokens.id, id)).limit(1);
    const token = found[0];
    if (!token) {
      throw new AppError("NOT_FOUND", 404, "tokens.notFound");
    }

    if (token.userId !== user.id && !isAdmin(user.role)) {
      throw new AppError("FORBIDDEN", 403, "tokens.cannotDeleteOther");
    }

    await db.delete(apiTokens).where(eq(apiTokens.id, id));
    return c.json({ ok: true });
  });

  return app;
}
