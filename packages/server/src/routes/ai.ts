import { AiTranslateSchema, type InferOutput } from "@openrin/contracts";
import { translateWithAi } from "../ai-translate.ts";
import type { ServerEnv } from "../env.ts";
import { AppError, resolveRequestLocaleFromContext, validateJson } from "../errors.ts";
import { requireAuth } from "../middleware/auth.ts";
import { Router } from "../router.ts";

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
