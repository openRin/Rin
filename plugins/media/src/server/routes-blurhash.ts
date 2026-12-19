import { type InferOutput, v } from "@openrin/contracts";
import type { Router } from "@openrin/contracts/router";
import { isAdmin } from "@openrin/core";
import type { ServerEnv } from "@openrin/server";
import { validateJson } from "@openrin/server/errors";
import {
  isMissingBlurhashColumnError,
  MAX_BLURHASH_LENGTH,
  normalizeBlurHash,
  RASTER_BLURHASH_MIMES,
} from "../lib/media-constants.ts";

const DEFAULT_MISSING_LIMIT = 50;
const MAX_MISSING_LIMIT = 100;
const MAX_BATCH_ITEMS = 50;

const RASTER_MIMES_SQL = RASTER_BLURHASH_MIMES.map((m) => `'${m}'`).join(", ");

function parseQueryInt(raw: string | undefined): number {
  const parsed = Number.parseInt(raw ?? "", 10);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

const BlurhashBatchSchema = v.object({
  items: v.pipe(
    v.array(
      v.object({
        id: v.pipe(v.number(), v.integer(), v.minValue(1)),
        blurhash: v.pipe(v.string(), v.trim(), v.minLength(6), v.maxLength(MAX_BLURHASH_LENGTH)),
      }),
    ),
    v.minLength(1),
    v.maxLength(MAX_BATCH_ITEMS),
  ),
});

interface MissingBlurhashRow {
  id: number;
  url: string;
  mime_type: string;
  width: number | null;
  height: number | null;
}

export interface BlurhashMissingItemDTO {
  id: number;
  url: string;
  mimeType: string;
  width: number | null;
  height: number | null;
}

export function registerMediaBlurhashRoutes(app: Router<ServerEnv>): void {
  app.get("/blurhash-missing", async (c) => {
    const user = c.get("user")!;
    const rawDb = c.get("rawDb");
    const admin = isAdmin(user.role);

    const rawLimit = parseQueryInt(c.req.query("limit"));
    const limit = Number.isFinite(rawLimit)
      ? Math.max(1, Math.min(MAX_MISSING_LIMIT, rawLimit))
      : DEFAULT_MISSING_LIMIT;

    const rawAfterId = parseQueryInt(c.req.query("afterId"));
    const afterId = Number.isFinite(rawAfterId) && rawAfterId > 0 ? rawAfterId : 0;

    const baseWhereParts = [
      `mime_type IN (${RASTER_MIMES_SQL})`,
      "(blurhash = '' OR blurhash IS NULL)",
    ];
    const baseArgs: (string | number)[] = [];
    if (!admin) {
      baseWhereParts.push("uploader_id = ?");
      baseArgs.push(user.id);
    }

    const listWhereParts = afterId > 0 ? [...baseWhereParts, "id > ?"] : baseWhereParts;
    const listArgs = afterId > 0 ? [...baseArgs, afterId, limit] : [...baseArgs, limit];
    const countWhereSql = baseWhereParts.join(" AND ");
    const listWhereSql = listWhereParts.join(" AND ");

    try {
      const [listRes, countRes] = await rawDb.batch([
        rawDb
          .prepare(
            `SELECT id, url, mime_type, width, height FROM media_assets WHERE ${listWhereSql} ORDER BY id ASC LIMIT ?`,
          )
          .bind(...listArgs),
        rawDb
          .prepare(`SELECT COUNT(*) AS total FROM media_assets WHERE ${countWhereSql}`)
          .bind(...baseArgs),
      ]);
      const rows = (listRes?.results ?? []) as MissingBlurhashRow[];
      const totalMissing = Number(
        (countRes?.results?.[0] as { total?: number } | undefined)?.total ?? rows.length,
      );
      const items: BlurhashMissingItemDTO[] = rows.map((row) => ({
        id: row.id,
        url: row.url,
        mimeType: row.mime_type,
        width: row.width ?? null,
        height: row.height ?? null,
      }));
      return c.json({ items, totalMissing, schemaReady: true });
    } catch (err) {
      if (isMissingBlurhashColumnError(err)) {
        return c.json({ items: [], totalMissing: 0, schemaReady: false });
      }
      throw err;
    }
  });

  app.post(
    "/blurhash-batch",
    validateJson(BlurhashBatchSchema, "media.invalidBatchPayload"),
    async (c) => {
      const user = c.get("user")!;
      const rawDb = c.get("rawDb");
      const admin = isAdmin(user.role);
      const input = c.req.valid<InferOutput<typeof BlurhashBatchSchema>>("json");

      const deduped = new Map<number, string>();
      let skippedCount = 0;
      for (const item of input.items) {
        const normalized = normalizeBlurHash(item.blurhash);
        if (!normalized) {
          skippedCount += 1;
          continue;
        }
        deduped.set(item.id, normalized);
      }

      if (deduped.size === 0) {
        return c.json({ ok: true, updatedCount: 0, skippedCount });
      }

      const stmts: D1PreparedStatement[] = [];
      for (const [id, blurhash] of deduped.entries()) {
        stmts.push(
          admin
            ? rawDb.prepare("UPDATE media_assets SET blurhash = ? WHERE id = ?").bind(blurhash, id)
            : rawDb
                .prepare("UPDATE media_assets SET blurhash = ? WHERE id = ? AND uploader_id = ?")
                .bind(blurhash, id, user.id),
        );
      }

      try {
        const results = await rawDb.batch(stmts);
        let updatedCount = 0;
        for (const res of results) {
          const changes = Number((res as { meta?: { changes?: number } })?.meta?.changes ?? 0);
          if (changes > 0) {
            updatedCount += 1;
          } else {
            skippedCount += 1;
          }
        }
        return c.json({ ok: true, updatedCount, skippedCount });
      } catch (err) {
        if (isMissingBlurhashColumnError(err)) {
          return c.json({ ok: true, updatedCount: 0, skippedCount: input.items.length });
        }
        throw err;
      }
    },
  );
}
