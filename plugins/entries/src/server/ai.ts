import { AiTranslateSchema } from "@openrin/blog-core/contracts";
import type { InferOutput } from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import type { ServerEnv } from "@openrin/server";
import { requireAuth } from "@openrin/server/auth";
import { AppError, resolveRequestLocaleFromContext, validateJson } from "@openrin/server/errors";
import { translateWithAi } from "../ai/translate-text.ts";

export function createAdminAiRoutes() {
  const app = new Router<ServerEnv>();
  app.use("*", requireAuth);

  app.post(
    "/translate",
    validateJson(AiTranslateSchema, "ai.invalidTranslatePayload"),
    async (c) => {
      const user = c.get("user")!;
      if (user.role !== "admin" && user.role !== "author") {
        throw new AppError("FORBIDDEN", 403, "ai.insufficientTranslatePermission");
      }

      const input = c.req.valid<InferOutput<typeof AiTranslateSchema>>("json");
      if (input.sourceLocale === input.targetLocale) {
        throw new AppError("BAD_REQUEST", 400, "ai.localesMustDiffer");
      }
      if (!input.blocks?.length && !input.contentMd?.trim()) {
        throw new AppError("BAD_REQUEST", 400, "ai.contentRequired");
      }

      const res = await translateWithAi(
        c.get("db"),
        input,
        resolveRequestLocaleFromContext(c),
        c.env,
      );
      return c.json(res);
    },
  );

  return app;
}
