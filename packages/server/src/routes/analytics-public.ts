import { type EntryStatsDTO, type InferOutput, RecordVisitSchema } from "@openrin/contracts";
import { PUBLIC_ENTRY_VIEWABLE_SQL, parseLockedEnvIds } from "@openrin/core";
import { addToHll, estimateHllCount } from "@openrin/core/hll";
import {
  isInsightsEnabledFromSettingsJson,
  normalizeRegionKey,
  prepareAnalyticsEventStatement,
  recordAnalyticsEvent,
} from "../analytics-insights-core/collector.ts";
import { maybeRunOpportunisticCompaction } from "../analytics-insights-core/compactor.ts";
import { METRIC } from "../analytics-insights-core/constants.ts";
import type { ServerEnv } from "../env.ts";
import { AppError, handleAppError, localizedErrorPayload, validateJson } from "../errors.ts";
import { rateLimit } from "../middleware/rate-limit.ts";
import { Router, type RouterContext } from "../router.ts";
import { serverTimingMiddleware } from "../timing.ts";
import { parseIdParam } from "../utils.ts";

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

function assertAnalyticsEnabled(rawJson: string | undefined, forceEnv?: string): void {
  if (parseLockedEnvIds(forceEnv).has("analytics")) return;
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

async function runEntryVisitWrite(
  db: D1Database,
  entryId: number,
  nextPv: number,
  nextHll: string,
  nowIso: string,
  insightsEnabled: boolean,
  insightInput: { pagePath: string; ip: string; region: string },
  env: ServerEnv["Bindings"],
): Promise<void> {
  const entryStatsStmt = db
    .prepare(
      "INSERT INTO entry_stats (entry_id, pv, hll_data, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(entry_id) DO UPDATE SET pv = entry_stats.pv + 1, hll_data = excluded.hll_data, updated_at = excluded.updated_at",
    )
    .bind(entryId, nextPv, nextHll, nowIso);

  if (!insightsEnabled) {
    await entryStatsStmt.run();
    return;
  }

  const bucketStmt = prepareAnalyticsEventStatement(
    db,
    {
      metric: METRIC.VISIT,
      pagePath: insightInput.pagePath,
      ip: insightInput.ip,
      region: insightInput.region,
      entryId,
    },
    env,
  );
  try {
    await db.batch([bucketStmt, entryStatsStmt]);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!message.includes("no such table: analytics_buckets")) {
      throw error;
    }
    await entryStatsStmt.run();
  }
  await maybeRunOpportunisticCompaction(db);
}

function tryWaitUntil(c: RouterContext<ServerEnv>, promise: Promise<unknown>): boolean {
  const ctx = c.executionCtx;
  if (ctx && typeof ctx.waitUntil === "function") {
    ctx.waitUntil(promise);
    return true;
  }
  return false;
}

export function createPublicAnalyticsRoutes() {
  const app = new Router<ServerEnv>();

  app.get("/stats/:entryId", async (c) => {
    const entryId = parseIdParam(c, "entryId", "analytics.invalidEntryId", { min: 1 });

    const db = c.get("rawDb");
    const timing = c.get("timing");
    const modStmt = db.prepare(
      "SELECT value_json FROM site_settings WHERE key = 'modules.states' LIMIT 1",
    );
    const entryStmt = db
      .prepare(
        "SELECT id FROM entries WHERE id = ? AND status = 'published' AND (published_at IS NULL OR published_at <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) LIMIT 1",
      )
      .bind(entryId);
    const statStmt = db
      .prepare("SELECT pv, hll_data FROM entry_stats WHERE entry_id = ? LIMIT 1")
      .bind(entryId);
    const [modRes, entryRes, statRes] = await timing.time("d1_read", () =>
      db.batch<SettingRow | { id: number } | StatRow>([modStmt, entryStmt, statStmt]),
    );

    assertAnalyticsEnabled((modRes?.results[0] as SettingRow | undefined)?.value_json);
    if (!entryRes?.results[0]) {
      throw new AppError("NOT_FOUND", 404, "entries.publishedNotFound");
    }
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
      const db = c.get("rawDb");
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
        if (
          !parseLockedEnvIds(c.env.RIN_FORCE_PLUGINS).has("analytics-insights") &&
          !isInsightsEnabledFromSettingsJson(modRow?.value_json)
        ) {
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
          timing.record("d1_write_bg", 0, "waitUntil");
        } else {
          await timing.time("d1_write", () => writeInsights);
        }
        c.header("Cache-Control", "no-store");
        return c.json({ ok: true });
      }

      const modStmt = db.prepare(
        "SELECT value_json FROM site_settings WHERE key = 'modules.states' LIMIT 1",
      );
      const entryStmt = db
        .prepare(
          `SELECT e.status, e.slug, e.type, s.pv, s.hll_data FROM entries e LEFT JOIN entry_stats s ON s.entry_id = e.id WHERE e.id = ? AND ${PUBLIC_ENTRY_VIEWABLE_SQL} LIMIT 1`,
        )
        .bind(entryId);
      const [modRes, entryRes] = await timing.time("d1_read", () =>
        db.batch<SettingRow | VisitReadRow>([modStmt, entryStmt]),
      );

      const rawModulesJson = (modRes?.results[0] as SettingRow | undefined)?.value_json;
      assertAnalyticsEnabled(rawModulesJson, c.env.RIN_FORCE_PLUGINS);
      const row = entryRes?.results[0] as VisitReadRow | undefined;
      const insightsEnabled =
        parseLockedEnvIds(c.env.RIN_FORCE_PLUGINS).has("analytics-insights") ||
        isInsightsEnabledFromSettingsJson(rawModulesJson);

      if (!row) {
        throw new AppError("NOT_FOUND", 404, "entries.publishedNotFound");
      }

      const ua = c.req.header("user-agent") ?? "";
      const day = new Date().toISOString().slice(0, 10);
      const visitorHash = await timing.time("visitor_hash", () =>
        sha256HexPrefix(`${ip}|${ua}|${day}`),
      );

      const endHll = timing.start("hll");
      const nextPv = (row.pv ?? 0) + 1;
      const nextHll = addToHll(row.hll_data ?? "", visitorHash);
      const uv = estimateHllCount(nextHll);
      endHll();
      const nowIso = new Date().toISOString();
      const pagePath = path || (row.type === "page" ? `/${row.slug}` : `/post/${row.slug}`);

      const writePromise = runEntryVisitWrite(
        db,
        entryId,
        nextPv,
        nextHll,
        nowIso,
        insightsEnabled,
        { pagePath, ip, region },
        c.env,
      );

      if (tryWaitUntil(c, writePromise)) {
        timing.record("d1_write_bg", 0, "waitUntil");
      } else {
        await timing.time("d1_write", () => writePromise);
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
  app.notFound(async (c) =>
    c.json(await localizedErrorPayload(c, "NOT_FOUND", "common.endpointNotFound"), 404),
  );
  app.onError(handleAppError);
  return app;
}
