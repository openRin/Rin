import { vValidator } from "@hono/valibot-validator";
import { type AnalyticsOverviewDTO, type EntryStatsDTO, RecordVisitSchema } from "@rin/contracts";
import { addToHll, DirectDataProvider, estimateHllCount } from "@rin/core";
import { comments, entries, entryStats, entryTranslations, friends } from "@rin/db";
import { desc, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import type { ServerEnv } from "../env.ts";
import { AppError, errorPayload } from "../errors.ts";
import { requirePermission } from "../middleware/auth.ts";
import { requireFeature } from "../middleware/feature.ts";

async function sha256HexPrefix(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function createPublicAnalyticsRoutes() {
  const app = new Hono<ServerEnv>();
  app.use("*", requireFeature("analytics"));

  app.get("/stats/:entryId", async (c) => {
    const entryId = Number.parseInt(c.req.param("entryId"), 10);
    if (!Number.isFinite(entryId) || entryId < 1) {
      throw new AppError("BAD_REQUEST", 400, "Invalid entryId");
    }

    const provider = new DirectDataProvider(c.get("db"));
    const stats = await provider.getEntryStats(entryId);
    return c.json(stats);
  });

  app.post(
    "/visit",
    vValidator("json", RecordVisitSchema, (result, c) => {
      if (!result.success) {
        return c.json(
          errorPayload("VALIDATION_ERROR", "Invalid visit payload", result.issues),
          400,
        );
      }
    }),
    async (c) => {
      const db = c.get("db");
      const { entryId } = c.req.valid("json");

      const entryRows = await db
        .select({ id: entries.id, status: entries.status })
        .from(entries)
        .where(eq(entries.id, entryId))
        .limit(1);
      if (entryRows[0]?.status !== "published") {
        throw new AppError("NOT_FOUND", 404, "Published entry not found");
      }

      const ip =
        c.req.header("cf-connecting-ip") ??
        c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ??
        "anon";
      const ua = c.req.header("user-agent") ?? "";
      const day = new Date().toISOString().slice(0, 10);
      const visitorHash = await sha256HexPrefix(`${ip}|${ua}|${day}`);

      const existing = (
        await db.select().from(entryStats).where(eq(entryStats.entryId, entryId)).limit(1)
      )[0];

      const nextPv = (existing?.pv ?? 0) + 1;
      const nextHll = addToHll(existing?.hllData ?? "", visitorHash);
      const nowIso = new Date().toISOString();

      if (existing) {
        await db
          .update(entryStats)
          .set({ pv: nextPv, hllData: nextHll, updatedAt: nowIso })
          .where(eq(entryStats.entryId, entryId));
      } else {
        await db
          .insert(entryStats)
          .values({ entryId, pv: nextPv, hllData: nextHll, updatedAt: nowIso })
          .onConflictDoNothing();
      }

      const dto: EntryStatsDTO = {
        entryId,
        pv: nextPv,
        uv: estimateHllCount(nextHll),
      };
      return c.json(dto);
    },
  );

  return app;
}

export function createAdminAnalyticsRoutes() {
  const app = new Hono<ServerEnv>();
  app.use("*", requirePermission("site:manage"));

  app.get("/overview", async (c) => {
    const db = c.get("db");

    const [
      totalEntriesRow,
      publishedEntriesRow,
      totalPvRow,
      pendingCommentsRow,
      pendingFriendsRow,
      topStatsRows,
      translationRows,
    ] = await Promise.all([
      db.select({ count: sql<number>`count(*)` }).from(entries),
      db
        .select({ count: sql<number>`count(*)` })
        .from(entries)
        .where(eq(entries.status, "published")),
      db.select({ sumPv: sql<number>`coalesce(sum(${entryStats.pv}), 0)` }).from(entryStats),
      db
        .select({ count: sql<number>`count(*)` })
        .from(comments)
        .where(eq(comments.status, "pending")),
      db
        .select({ count: sql<number>`count(*)` })
        .from(friends)
        .where(eq(friends.status, "pending")),
      db
        .select({
          entryId: entryStats.entryId,
          pv: entryStats.pv,
          hllData: entryStats.hllData,
          slug: entries.slug,
        })
        .from(entryStats)
        .innerJoin(entries, eq(entryStats.entryId, entries.id))
        .orderBy(desc(entryStats.pv))
        .limit(10),
      db
        .select({ entryId: entryTranslations.entryId, title: entryTranslations.title })
        .from(entryTranslations),
    ]);

    const titleMap = new Map<number, string>();
    for (const tr of translationRows) {
      if (!titleMap.has(tr.entryId)) {
        titleMap.set(tr.entryId, tr.title);
      }
    }

    const overview: AnalyticsOverviewDTO = {
      totalPv: Number(totalPvRow[0]?.sumPv ?? 0),
      totalEntries: Number(totalEntriesRow[0]?.count ?? 0),
      publishedEntries: Number(publishedEntriesRow[0]?.count ?? 0),
      pendingComments: Number(pendingCommentsRow[0]?.count ?? 0),
      pendingFriends: Number(pendingFriendsRow[0]?.count ?? 0),
      topEntries: topStatsRows.map((r) => ({
        entryId: r.entryId,
        slug: r.slug,
        title: titleMap.get(r.entryId) ?? r.slug,
        pv: r.pv,
        uv: estimateHllCount(r.hllData),
      })),
    };

    return c.json(overview);
  });

  return app;
}
