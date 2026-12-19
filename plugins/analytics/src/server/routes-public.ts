import { Buffer } from "node:buffer";
import { PUBLIC_ENTRY_VIEWABLE_SQL } from "@openrin/blog-core";
import type { EntryStatsDTO } from "@openrin/blog-core/contracts";
import { buildEntryPath, RecordVisitSchema } from "@openrin/blog-core/contracts";
import type { InferOutput } from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import { parseLockedEnvIds } from "@openrin/core";
import type { ServerEnv } from "@openrin/server";
import { setCacheScope, skipD1Bookmark } from "@openrin/server/cache-scope";
import {
  AppError,
  handleAppError,
  localizedErrorPayload,
  validateJson,
} from "@openrin/server/errors";
import { rateLimit } from "@openrin/server/rate-limit";
import { serverTimingMiddleware } from "@openrin/server/timing";
import { parseIdParam } from "@openrin/server/utils";
import { addToHll, estimateHllCount } from "./hll.ts";

export interface AnalyticsVisitSinkInput {
  pagePath: string;
  ip: string;
  region: string;
  entryId?: number;
}

export interface AnalyticsVisitSink {
  isEnabledFromSettingsJson(rawJson: string | undefined): boolean;
  normalizeRegionKey(request: Request): string;
  prepareVisitStatement(
    db: D1Database,
    input: AnalyticsVisitSinkInput,
    env?: ServerEnv["Bindings"],
  ): D1PreparedStatement;
  recordVisit(
    db: D1Database,
    input: AnalyticsVisitSinkInput,
    env?: ServerEnv["Bindings"],
  ): Promise<void>;
}

export type AnalyticsVisitSinkProvider = () => AnalyticsVisitSink | null;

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
  return Buffer.from(digest).toString("hex");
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
  sink: AnalyticsVisitSink | null,
  insightInput: { pagePath: string; ip: string; region: string },
  env: ServerEnv["Bindings"],
): Promise<void> {
  const entryStatsStmt = db
    .prepare(
      "INSERT INTO entry_stats (entry_id, pv, hll_data, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(entry_id) DO UPDATE SET pv = entry_stats.pv + 1, hll_data = excluded.hll_data, updated_at = excluded.updated_at",
    )
    .bind(entryId, nextPv, nextHll, nowIso);

  if (!sink) {
    await entryStatsStmt.run();
    return;
  }

  const bucketStmt = sink.prepareVisitStatement(
    db,
    {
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
}

export function createPublicAnalyticsRoutes(getVisitSink?: AnalyticsVisitSinkProvider) {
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
      setCacheScope(c, "none");
      skipD1Bookmark(c);
      const db = c.get("rawDb");
      const timing = c.get("timing");
      const { entryId, path } = c.req.valid<InferOutput<typeof RecordVisitSchema>>("json");
      const ip =
        c.req.header("cf-connecting-ip") ??
        c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ??
        "anon";
      const sink = getVisitSink?.() ?? null;
      const region = sink ? sink.normalizeRegionKey(c.req.raw) : "unknown";

      if (entryId === undefined) {
        const modRow = await db
          .prepare("SELECT value_json FROM site_settings WHERE key = 'modules.states' LIMIT 1")
          .first<SettingRow>();
        if (
          !sink ||
          (!parseLockedEnvIds(c.env.RIN_FORCE_PLUGINS).has("analytics-insights") &&
            !sink.isEnabledFromSettingsJson(modRow?.value_json))
        ) {
          throw new AppError("MODULE_DISABLED", 403, "common.moduleDisabled", {
            params: { featureId: "analytics-insights" },
          });
        }
        await timing.time("d1_write", () =>
          sink.recordVisit(
            db,
            {
              pagePath: path || "/",
              ip,
              region,
            },
            c.env,
          ),
        );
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
      const activeSink =
        sink &&
        (parseLockedEnvIds(c.env.RIN_FORCE_PLUGINS).has("analytics-insights") ||
          sink.isEnabledFromSettingsJson(rawModulesJson))
          ? sink
          : null;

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
      const pagePath = path || buildEntryPath({ id: entryId, slug: row.slug, type: row.type });

      await timing.time("d1_write", () =>
        runEntryVisitWrite(
          db,
          entryId,
          nextPv,
          nextHll,
          nowIso,
          activeSink,
          { pagePath, ip, region },
          c.env,
        ),
      );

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

export function createPublicAnalyticsApp(
  getVisitSink?: AnalyticsVisitSinkProvider,
): Router<ServerEnv> {
  const app = new Router<ServerEnv>();
  app.use("*", serverTimingMiddleware);
  app.route("/api/v1/analytics", createPublicAnalyticsRoutes(getVisitSink));
  app.notFound(async (c) =>
    c.json(await localizedErrorPayload(c, "NOT_FOUND", "common.endpointNotFound"), 404),
  );
  app.onError(handleAppError);
  return app;
}
