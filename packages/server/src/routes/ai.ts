import { vValidator } from "@hono/valibot-validator";
import { AiTranslateSchema } from "@rin/contracts";
import { Hono } from "hono";
import { translateWithAi } from "../ai-translate.ts";
import type { ServerEnv } from "../env.ts";
import { AppError, errorPayload } from "../errors.ts";
import { requireAuth } from "../middleware/auth.ts";

export function createAdminAiRoutes() {
  const app = new Hono<ServerEnv>();
  app.use("*", requireAuth);

  app.post(
    "/translate",
    vValidator("json", AiTranslateSchema, (result, c) => {
      if (!result.success) {
        return c.json(
          errorPayload("VALIDATION_ERROR", "Invalid translation payload", result.issues),
          400,
        );
      }
    }),
    async (c) => {
      const user = c.get("user")!;
      if (user.role !== "admin" && user.role !== "author") {
        throw new AppError("FORBIDDEN", 403, "Insufficient permissions to use AI translation");
      }

      const input = c.req.valid("json");
      if (input.sourceLocale === input.targetLocale) {
        throw new AppError("BAD_REQUEST", 400, "Source and target locales must differ");
      }
      if (!input.blocks?.length && !input.contentMd?.trim()) {
        throw new AppError("BAD_REQUEST", 400, "Either contentMd or blocks must be non-empty");
      }

      const res = await translateWithAi(c.get("db"), input);
      return c.json(res);
    },
  );

  return app;
}
