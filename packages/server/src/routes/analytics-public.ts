import { type EntryStatsDTO, type InferOutput, RecordVisitSchema } from "@openrin/contracts";
import { addToHll, estimateHllCount } from "@openrin/core/hll";
import type { ServerEnv } from "../env.ts";
import { AppError, handleAppError, localizedErrorPayload, validateJson } from "../errors.ts";
import { rateLimit } from "../middleware/rate-limit.ts";
import {
  isInsightsEnabledFromSettingsJson,
  normalizeRegionKey,
  recordAnalyticsEvent,
} from "../plugins/analytics-insights/collector.ts";
import { maybeRunOpportunisticCompaction } from "../plugins/analytics-insights/compactor.ts";
import { METRIC } from "../plugins/analytics-insights/constants.ts";
import { Router, type RouterContext } from "../router.ts";
import { serverTimingMiddleware } from "../timing.ts";

interface SettingRow {
  value_json: string;
}

interface StatRow {
  pv: number;
  hll_data: string;
}

interface VisitReadRow {
  status: string;
  slug: string;
  type: "post" | "page";
  pv: number | null;
  hll_data: string | null;
}

async function sha256HexPrefix(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function assertAnalyticsEnabled(rawJson: string | undefined): void {
  if (!rawJson) return;
  try {
    const parsed = JSON.parse(rawJson) as Record<string, unknown>;
    if (parsed.analytics === false) {
      throw new AppError("MODULE_DISABLED", 403, "common.moduleDisabled", {
        params: { featureId: "analytics" },
      });
    }
  } catch (err) {
    if (err instanceof AppError) throw err;
  }
}

function tryWaitUntil(c: RouterContext<ServerEnv>, promise: Promise<unknown>): boolean {
  try {
    const ctx = c.executionCtx;
    if (ctx && typeof ctx.waitUntil === "function") {
      ctx.waitUntil(promise);
      return true;
    }
  } catch {
    // No ExecutionContext in unit tests or Node/Bun environments
  }
  return false;
}

export function createPublicAnalyticsRoutes() {
  const app = new Router<ServerEnv>();

  app.get("/stats/:entryId", async (c) => {
    const entryId = Number.parseInt(c.req.param("entryId"), 10);
    if (!Number.isFinite(entryId) || entryId < 1) {
      throw new AppError("BAD_REQUEST", 400, "analytics.invalidEntryId");
    }

    const db = c.get("rawDb") ?? c.env.DB;
    const timing = c.get("timing");
    const modStmt = db.prepare(
      "SELECT value_json FROM site_settings WHERE key = 'modules.states' LIMIT 1",
    );
    const statStmt = db
      .prepare("SELECT pv, hll_data FROM entry_stats WHERE entry_id = ? LIMIT 1")
      .bind(entryId);
    const [modRes, statRes] = await (timing
      ? timing.time("d1_read", () => db.batch<SettingRow | StatRow>([modStmt, statStmt]))
      : db.batch<SettingRow | StatRow>([modStmt, statStmt]));

    assertAnalyticsEnabled((modRes?.results[0] as SettingRow | undefined)?.value_json);
    const row = statRes?.results[0] as StatRow | undefined;

    const dto: EntryStatsDTO = {
      entryId,
      pv: row?.pv ?? 0,
      uv: row?.hll_data ? estimateHllCount(row.hll_data) : 0,
    };
    c.header("Cache-Control", "no-store");
    return c.json(dto);
  });

  app.post(
    "/visit",
    rateLimit({ scope: "analytics:visit", limit: 120, windowSec: 60 }),
    validateJson(RecordVisitSchema, "analytics.invalidVisitPayload"),
    async (c) => {
      const db = c.get("rawDb") ?? c.env.DB;
      const timing = c.get("timing");
      const { entryId, path } = c.req.valid<InferOutput<typeof RecordVisitSchema>>("json");
      const ip =
        c.req.header("cf-connecting-ip") ??
        c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ??
        "anon";
      const region = normalizeRegionKey(c.req.raw);

      if (entryId === undefined) {
        const modRow = await db
          .prepare("SELECT value_json FROM site_settings WHERE key = 'modules.states' LIMIT 1")
          .first<SettingRow>();
        if (!isInsightsEnabledFromSettingsJson(modRow?.value_json)) {
          throw new AppError("MODULE_DISABLED", 403, "common.moduleDisabled", {
            params: { featureId: "analytics-insights" },
          });
        }
        const writeInsights = (async () => {
          await recordAnalyticsEvent(
            db,
            {
              metric: METRIC.VISIT,
              pagePath: path || "/",
              ip,
              region,
            },
            c.env,
          );
          await maybeRunOpportunisticCompaction(db);
        })();
        if (tryWaitUntil(c, writeInsights)) {
          timing?.record("d1_write_bg", 0, "waitUntil");
        } else {
          await (timing ? timing.time("d1_write", () => writeInsights) : writeInsights);
        }
        c.header("Cache-Control", "no-store");
        return c.json({ ok: true });
      }

      const modStmt = db.prepare(
        "SELECT value_json FROM site_settings WHERE key = 'modules.states' LIMIT 1",
      );
      const entryStmt = db
        .prepare(
          "SELECT e.status, e.slug, e.type, s.pv, s.hll_data FROM entries e LEFT JOIN entry_stats s ON s.entry_id = e.id WHERE e.id = ? LIMIT 1",
        )
        .bind(entryId);
      const [modRes, entryRes] = await (timing
        ? timing.time("d1_read", () => db.batch<SettingRow | VisitReadRow>([modStmt, entryStmt]))
        : db.batch<SettingRow | VisitReadRow>([modStmt, entryStmt]));

      const rawModulesJson = (modRes?.results[0] as SettingRow | undefined)?.value_json;
      assertAnalyticsEnabled(rawModulesJson);
      const row = entryRes?.results[0] as VisitReadRow | undefined;
      if (row?.status !== "published") {
        throw new AppError("NOT_FOUND", 404, "entries.publishedNotFound");
      }

      const ua = c.req.header("user-agent") ?? "";
      const day = new Date().toISOString().slice(0, 10);
      const visitorHash = await (timing
        ? timing.time("visitor_hash", () => sha256HexPrefix(`${ip}|${ua}|${day}`))
        : sha256HexPrefix(`${ip}|${ua}|${day}`));

      const endHll = timing?.start("hll");
      const nextPv = (row.pv ?? 0) + 1;
      const nextHll = addToHll(row.hll_data ?? "", visitorHash);
      const uv = estimateHllCount(nextHll);
      endHll?.();
      const nowIso = new Date().toISOString();
      const pagePath = path || (row.type === "page" ? `/${row.slug}` : `/post/${row.slug}`);

      const writePromise = (async () => {
        await db
          .prepare(
            "INSERT INTO entry_stats (entry_id, pv, hll_data, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(entry_id) DO UPDATE SET pv = entry_stats.pv + 1, hll_data = excluded.hll_data, updated_at = excluded.updated_at",
          )
          .bind(entryId, nextPv, nextHll, nowIso)
          .run();
        if (isInsightsEnabledFromSettingsJson(rawModulesJson)) {
          await recordAnalyticsEvent(
            db,
            {
              metric: METRIC.VISIT,
              pagePath,
              ip,
              region,
              entryId,
            },
            c.env,
          );
          await maybeRunOpportunisticCompaction(db);
        }
      })();

      if (tryWaitUntil(c, writePromise)) {
        timing?.record("d1_write_bg", 0, "waitUntil");
      } else {
        await (timing ? timing.time("d1_write", () => writePromise) : writePromise);
      }

      const dto: EntryStatsDTO = {
        entryId,
        pv: nextPv,
        uv,
      };
      c.header("Cache-Control", "no-store");
      return c.json(dto);
    },
  );

  return app;
}

export function createPublicAnalyticsApp(): Router<ServerEnv> {
  const app = new Router<ServerEnv>();
  app.use("*", serverTimingMiddleware);
  app.route("/api/v1/analytics", createPublicAnalyticsRoutes());
  app.notFound((c) =>
    c.json(localizedErrorPayload(c, "NOT_FOUND", "common.endpointNotFound"), 404),
  );
  app.onError(handleAppError);
  return app;
}
