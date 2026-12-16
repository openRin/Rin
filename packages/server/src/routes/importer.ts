import { ImportMarkdownSchema, ImportWordPressSchema, type InferOutput } from "@openrin/contracts";
import type { ServerEnv } from "../env.ts";
import { AppError, validateJson } from "../errors.ts";
import { requirePermission } from "../middleware/auth.ts";
import { requireFeature } from "../middleware/feature.ts";
import { Router } from "../router.ts";
import {
  exportRinArchiveZip,
  importRinArchive,
  parseBoolField,
} from "../services/importer-archive.ts";
import { importMarkdownItems, importWordPressXml } from "../services/importer-entries.ts";

export function createImporterRoutes() {
  const app = new Router<ServerEnv>();
  app.use("*", requirePermission("site:manage"));
  app.use("*", requireFeature("importer"));

  app.post(
    "/markdown",
    validateJson(ImportMarkdownSchema, "importer.invalidMarkdownPayload"),
    async (c) => {
      const user = c.get("user")!;
      const input = c.req.valid<InferOutput<typeof ImportMarkdownSchema>>("json");
      const stats = await importMarkdownItems({
        db: c.get("db"),
        d1: c.get("rawDb"),
        authorId: user.id,
        input,
      });
      return c.json(stats);
    },
  );

  app.post(
    "/wordpress",
    validateJson(ImportWordPressSchema, "importer.invalidWordPressPayload"),
    async (c) => {
      const user = c.get("user")!;
      const input = c.req.valid<InferOutput<typeof ImportWordPressSchema>>("json");
      const stats = await importWordPressXml({
        db: c.get("db"),
        d1: c.get("rawDb"),
        authorId: user.id,
        input,
      });
      return c.json(stats);
    },
  );

  app.post("/rin-archive", async (c) => {
    const user = c.get("user")!;
    const body = await c.req.parseBody();
    const file = body.file;
    if (!(file instanceof File)) {
      throw new AppError("VALIDATION_ERROR", 400, "importer.zipFieldRequired");
    }

    const rawLocale = typeof body.locale === "string" ? body.locale : undefined;
    const includeEntries = parseBoolField(body.includeEntries, true);
    const includeMoments = parseBoolField(body.includeMoments, true);
    const includeFriends = parseBoolField(body.includeFriends, true);
    const includeComments = parseBoolField(body.includeComments, true);
    if (!includeEntries && !includeMoments && !includeFriends && !includeComments) {
      throw new AppError("VALIDATION_ERROR", 400, "importer.selectContentType");
    }

    const stats = await importRinArchive({
      db: c.get("db"),
      d1: c.get("rawDb"),
      env: c.env,
      userId: user.id,
      file,
      rawLocale,
      includeEntries,
      includeMoments,
      includeFriends,
      includeComments,
    });
    return c.json(stats);
  });

  app.get("/export", async (c) => {
    const zipBytes = await exportRinArchiveZip(c.get("db"), c.env);
    const dateTag = new Date().toISOString().slice(0, 10);
    return new Response(Buffer.from(zipBytes), {
      status: 200,
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="rin-backup-${dateTag}.zip"`,
      },
    });
  });

  return app;
}
