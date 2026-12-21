import { ImportMarkdownSchema, ImportWordPressSchema } from "@openrin/blog-core/contracts";
import type { InferOutput } from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import type { ServerEnv } from "@openrin/server";
import { requirePermission } from "@openrin/server/auth";
import { setCacheScope } from "@openrin/server/cache-scope";
import { AppError, validateJson } from "@openrin/server/errors";
import {
  exportRinArchiveStream,
  importRinArchive,
  parseBoolField,
} from "../lib/importer-archive.ts";
import { importMarkdownItems, importWordPressXml } from "../lib/importer-entries.ts";

const MAX_ARCHIVE_UPLOAD_BYTES = 50 * 1024 * 1024;

export function createImporterRoutes() {
  const app = new Router<ServerEnv>();
  app.use("*", requirePermission("importer:run"));

  app.post(
    "/markdown",
    validateJson(ImportMarkdownSchema, "importer.invalidMarkdownPayload"),
    async (c) => {
      const user = c.get("user")!;
      const input = c.req.valid<InferOutput<typeof ImportMarkdownSchema>>("json");
      let hasPublicChange = false;
      const stats = await importMarkdownItems({
        db: c.get("db"),
        d1: c.get("rawDb"),
        env: c.env,
        authorId: user.id,
        input,
        onPublicChange: () => {
          hasPublicChange = true;
        },
      });
      setCacheScope(c, hasPublicChange ? "full" : "none");
      return c.json(stats);
    },
  );

  app.post(
    "/wordpress",
    validateJson(ImportWordPressSchema, "importer.invalidWordPressPayload"),
    async (c) => {
      const user = c.get("user")!;
      const input = c.req.valid<InferOutput<typeof ImportWordPressSchema>>("json");
      let hasPublicChange = false;
      const stats = await importWordPressXml({
        db: c.get("db"),
        d1: c.get("rawDb"),
        env: c.env,
        authorId: user.id,
        input,
        onPublicChange: () => {
          hasPublicChange = true;
        },
      });
      setCacheScope(c, hasPublicChange ? "full" : "none");
      return c.json(stats);
    },
  );

  app.post("/rin-archive", async (c) => {
    const user = c.get("user")!;
    const contentLength = Number.parseInt(c.req.header("content-length") ?? "", 10);
    if (Number.isFinite(contentLength) && contentLength > MAX_ARCHIVE_UPLOAD_BYTES + 256 * 1024) {
      throw new AppError("VALIDATION_ERROR", 400, "media.fileSizeRange");
    }
    const body = await c.req.parseBody();
    const file = body.file;
    if (!(file instanceof File)) {
      throw new AppError("VALIDATION_ERROR", 400, "importer.zipFieldRequired");
    }
    if (file.size <= 0 || file.size > MAX_ARCHIVE_UPLOAD_BYTES) {
      throw new AppError("VALIDATION_ERROR", 400, "media.fileSizeRange");
    }

    const rawLocale = typeof body.locale === "string" ? body.locale : undefined;
    const includeEntries = parseBoolField(body.includeEntries, true);
    const includeMoments = parseBoolField(body.includeMoments, true);
    const includeFriends = parseBoolField(body.includeFriends, true);
    const includeComments = parseBoolField(body.includeComments, true);
    if (!includeEntries && !includeMoments && !includeFriends && !includeComments) {
      throw new AppError("VALIDATION_ERROR", 400, "importer.selectContentType");
    }

    let hasPublicChange = false;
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
      onPublicChange: () => {
        hasPublicChange = true;
      },
    });
    setCacheScope(c, hasPublicChange ? "full" : "none");
    return c.json(stats);
  });

  app.get("/export", async (c) => {
    const stream = await exportRinArchiveStream(c.get("db"), c.env);
    const dateTag = new Date().toISOString().slice(0, 10);
    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="rin-backup-${dateTag}.zip"`,
      },
    });
  });

  return app;
}
