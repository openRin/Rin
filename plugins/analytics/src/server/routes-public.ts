import { Buffer } from "node:buffer";
import { PUBLIC_ENTRY_VIEWABLE_SQL } from "@openrin/blog-core";
import type { EntryStatsDTO } from "@openrin/blog-core/contracts";
import { buildEntryPath, RecordVisitSchema } from "@openrin/blog-core/contracts";
import type { InferOutput } from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import { parseLockedEnvIds } from "@openrin/core";
import type { ServerEnv } from "@openrin/server";
import { skipD1Bookmark } from "@openrin/server/d1-session";
import {
  AppError,
  handleAppError,
  isD1ReadOnlyOrQuotaError,
  localizedErrorPayload,
  validateJson,
} from "@openrin/server/errors";
import { rateLimit } from "@openrin/server/rate-limit";
import { serverTimingMiddleware } from "@openrin/server/timing";
import { parseIdParam } from "@openrin/server/utils";
import { estimateHllCount, updateHll } from "./hll.ts";

const TEXT_ENCODER = new TextEncoder();

interface PluginHostSnapshotLike {
  getSnapshot(
    env: ServerEnv["Bindings"],
    db?: D1Database,
  ): Promise<{ states?: Record<string, boolean> }>;
}

async function readWarmModuleStates(
  c: { get: (key: never) => unknown; env: ServerEnv["Bindings"] },
  db: D1Database,
): Promise<Record<string, boolean> | null> {
  const host = c.get("pluginHost" as never) as PluginHostSnapshotLike | undefined;
  if (!host || typeof host.getSnapshot !== "function") return null;
  try {
    const snap = await host.getSnapshot(c.env, db);
    return snap?.states && typeof snap.states === "object" ? snap.states : null;
  } catch {
    return null;
  }
}

function assertAnalyticsEnabledFromStates(
  states: Record<string, boolean>,
  forceEnv?: string,
): void {
  if (parseLockedEnvIds(forceEnv).has("analytics")) return;
  if (states.analytics === false) {
    throw new AppError("MODULE_DISABLED", 403, "common.moduleDisabled", {
      params: { featureId: "analytics" },
    });
  }
}

export interface AnalyticsVisitSinkInput {
  pagePath: string;
  ip: string;
  region: string;
  referer?: string;
  entryId?: number;
}

export interface AnalyticsVisitSink {
  isEnabledFromSettingsJson(rawJson: string | undefined): boolean;
  normalizeRegionKey(request: Request): string;
  usesR2Spool?(env?: ServerEnv["Bindings"]): boolean;
  sanitizeRefererUrl?(
    rawReferer: string | null | undefined,
    siteOrigin?: string | null,
    currentPagePath?: string | null,
  ): string;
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
  maybeCompactInBackground?(env?: ServerEnv["Bindings"]): void;
}

export type AnalyticsVisitSinkProvider = () => AnalyticsVisitSink | null;

interface SettingRow {
  value_json: string;
}

interface StatReadRow {
  id: number;
  pv: number | null;
  hll_data: string | null;
}

interface VisitReadRow {
  status: string;
  slug: string;
  type: "post" | "page";
  pv: number | null;
  hll_data: string | null;
}

async function sha256HexPrefix(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", TEXT_ENCODER.encode(input));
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
  nextHll: string | null,
  nowIso: string,
  sink: AnalyticsVisitSink | null,
  insightInput: { pagePath: string; ip: string; region: string; referer?: string },
  env: ServerEnv["Bindings"],
): Promise<void> {
  const entryStatsStmt =
    nextHll === null
      ? db
          .prepare("UPDATE entry_stats SET pv = pv + 1, updated_at = ? WHERE entry_id = ?")
          .bind(nowIso, entryId)
      : db
          .prepare(
            "INSERT INTO entry_stats (entry_id, pv, hll_data, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(entry_id) DO UPDATE SET pv = entry_stats.pv + 1, hll_data = excluded.hll_data, updated_at = excluded.updated_at",
          )
          .bind(entryId, nextPv, nextHll, nowIso);

  if (!sink) {
    await entryStatsStmt.run();
    return;
  }

  if (sink.usesR2Spool?.(env)) {
    const [, spoolErr] = await Promise.all([
      entryStatsStmt.run(),
      sink
        .recordVisit(
          db,
          {
            pagePath: insightInput.pagePath,
            ip: insightInput.ip,
            region: insightInput.region,
            referer: insightInput.referer,
            entryId,
          },
          env,
        )
        .then(() => null)
        .catch((err) => err),
    ]);
    if (spoolErr) {
      console.warn("[analytics] R2 spool visit write failed:", spoolErr);
    }
    return;
  }

  const bucketStmt = sink.prepareVisitStatement(
    db,
    {
      pagePath: insightInput.pagePath,
      ip: insightInput.ip,
      region: insightInput.region,
      referer: insightInput.referer,
      entryId,
    },
    env,
  );
  try {
    await db.batch([bucketStmt, entryStatsStmt]);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (
      !message.includes("no such table: analytics_events") &&
      !message.includes("no such table: analytics_buckets")
    ) {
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
    const warmStates = await readWarmModuleStates(c, db);
    const entryStmt = db
      .prepare(
        "SELECT e.id, s.pv, s.hll_data FROM entries e LEFT JOIN entry_stats s ON s.entry_id = e.id WHERE e.id = ? AND e.status = 'published' AND (e.published_at IS NULL OR e.published_at <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) LIMIT 1",
      )
      .bind(entryId);
    let row: StatReadRow | undefined;
    if (warmStates) {
      assertAnalyticsEnabledFromStates(warmStates, c.env.RIN_FORCE_PLUGINS);
      row = (await timing.time("d1_read", () => entryStmt.first<StatReadRow>())) ?? undefined;
    } else {
      const modStmt = db.prepare(
        "SELECT value_json FROM site_settings WHERE key = 'modules.states' LIMIT 1",
      );
      const [modRes, entryRes] = await timing.time("d1_read", () =>
        db.batch<SettingRow | StatReadRow>([modStmt, entryStmt]),
      );
      assertAnalyticsEnabled(
        (modRes?.results[0] as SettingRow | undefined)?.value_json,
        c.env.RIN_FORCE_PLUGINS,
      );
      row = entryRes?.results[0] as StatReadRow | undefined;
    }
    if (!row) {
      throw new AppError("NOT_FOUND", 404, "entries.publishedNotFound");
    }

    const dto: EntryStatsDTO = {
      entryId,
      pv: row.pv ?? 0,
      uv: row.hll_data ? estimateHllCount(row.hll_data) : 0,
    };
    c.header("Cache-Control", "no-store");
    return c.json(dto);
  });

  app.post(
    "/visit",
    rateLimit({ scope: "analytics:visit", limit: 120, windowSec: 60 }),
    validateJson(RecordVisitSchema, "analytics.invalidVisitPayload"),
    async (c) => {
      skipD1Bookmark(c);
      const db = c.get("rawDb");
      const timing = c.get("timing");
      const {
        entryId,
        path,
        referer: bodyReferer,
      } = c.req.valid<InferOutput<typeof RecordVisitSchema>>("json");
      const ip =
        c.req.header("cf-connecting-ip") ??
        c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ??
        "anon";
      const sink = getVisitSink?.() ?? null;
      const region = sink ? sink.normalizeRegionKey(c.req.raw) : "unknown";
      const siteOrigin = c.env.SITE_ORIGIN || new URL(c.req.url).origin;
      const rawReferer = bodyReferer?.trim() || c.req.header("referer") || "";
      const resolveSafeReferer = (targetPath: string) =>
        sink?.sanitizeRefererUrl ? sink.sanitizeRefererUrl(rawReferer, siteOrigin, targetPath) : "";

      if (entryId === undefined) {
        const warmStates = await readWarmModuleStates(c, db);
        const insightsForced = parseLockedEnvIds(c.env.RIN_FORCE_PLUGINS).has("analytics-insights");
        let insightsEnabled = false;
        if (sink) {
          if (insightsForced) {
            insightsEnabled = true;
          } else if (warmStates) {
            insightsEnabled = warmStates["analytics-insights"] !== false;
          } else {
            const modRow = await db
              .prepare("SELECT value_json FROM site_settings WHERE key = 'modules.states' LIMIT 1")
              .first<SettingRow>();
            insightsEnabled = sink.isEnabledFromSettingsJson(modRow?.value_json);
          }
        }
        if (!sink || !insightsEnabled) {
          throw new AppError("MODULE_DISABLED", 403, "common.moduleDisabled", {
            params: { featureId: "analytics-insights" },
          });
        }
        const visitPath = path || "/";
        try {
          await timing.time("d1_write", () =>
            sink.recordVisit(
              db,
              {
                pagePath: visitPath,
                ip,
                region,
                referer: resolveSafeReferer(visitPath),
              },
              c.env,
            ),
          );
        } catch (err) {
          if (isD1ReadOnlyOrQuotaError(err)) {
            console.warn(
              "[analytics] Skipping page visit write due to D1 read-only/quota limit:",
              err,
            );
            c.header("Cache-Control", "no-store");
            c.header("X-Rin-Degraded", "d1-write-quota");
            return c.json({ ok: true, degraded: true });
          }
          throw err;
        }
        sink.maybeCompactInBackground?.(c.env);
        c.header("Cache-Control", "no-store");
        return c.json({ ok: true });
      }

      const warmStates = await readWarmModuleStates(c, db);
      const entryStmt = db
        .prepare(
          `SELECT e.status, e.slug, e.type, s.pv, s.hll_data FROM entries e LEFT JOIN entry_stats s ON s.entry_id = e.id WHERE e.id = ? AND ${PUBLIC_ENTRY_VIEWABLE_SQL} LIMIT 1`,
        )
        .bind(entryId);
      let row: VisitReadRow | undefined;
      let activeSink: AnalyticsVisitSink | null = null;
      const insightsForced = parseLockedEnvIds(c.env.RIN_FORCE_PLUGINS).has("analytics-insights");
      if (warmStates) {
        assertAnalyticsEnabledFromStates(warmStates, c.env.RIN_FORCE_PLUGINS);
        row = (await timing.time("d1_read", () => entryStmt.first<VisitReadRow>())) ?? undefined;
        activeSink =
          sink && (insightsForced || warmStates["analytics-insights"] !== false) ? sink : null;
      } else {
        const modStmt = db.prepare(
          "SELECT value_json FROM site_settings WHERE key = 'modules.states' LIMIT 1",
        );
        const [modRes, entryRes] = await timing.time("d1_read", () =>
          db.batch<SettingRow | VisitReadRow>([modStmt, entryStmt]),
        );
        const rawModulesJson = (modRes?.results[0] as SettingRow | undefined)?.value_json;
        assertAnalyticsEnabled(rawModulesJson, c.env.RIN_FORCE_PLUGINS);
        row = entryRes?.results[0] as VisitReadRow | undefined;
        activeSink =
          sink && (insightsForced || sink.isEnabledFromSettingsJson(rawModulesJson)) ? sink : null;
      }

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
      const hllUpdate = updateHll(row.hll_data ?? "", visitorHash);
      const uv = hllUpdate.estimate;
      const hllToWrite =
        !hllUpdate.changed && row.pv !== null && row.hll_data ? null : hllUpdate.hll;
      endHll();
      const nowIso = new Date().toISOString();
      const pagePath = path || buildEntryPath({ id: entryId, slug: row.slug, type: row.type });

      try {
        await timing.time("d1_write", () =>
          runEntryVisitWrite(
            db,
            entryId,
            nextPv,
            hllToWrite,
            nowIso,
            activeSink,
            { pagePath, ip, region, referer: resolveSafeReferer(pagePath) },
            c.env,
          ),
        );
      } catch (err) {
        if (isD1ReadOnlyOrQuotaError(err)) {
          console.warn(
            "[analytics] Skipping entry visit write due to D1 read-only/quota limit:",
            err,
          );
          c.header("Cache-Control", "no-store");
          c.header("X-Rin-Degraded", "d1-write-quota");
          return c.json({
            entryId,
            pv: row.pv ?? 0,
            uv: row.hll_data ? estimateHllCount(row.hll_data) : 0,
            degraded: true,
          });
        }
        throw err;
      }
      activeSink?.maybeCompactInBackground?.(c.env);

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
