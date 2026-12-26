import { PUBLIC_ENTRY_VIEWABLE_SQL } from "@openrin/blog-core";
import type { EntryStatsDTO } from "@openrin/blog-core/contracts";
import { buildEntryPath, RecordVisitSchema } from "@openrin/blog-core/contracts";
import type { InferOutput } from "@openrin/contracts";
import { Router, type RouterContext } from "@openrin/contracts/router";
import { isMissingTableError, parseLockedEnvIds } from "@openrin/core";
import type { RinEnv, ServerEnv } from "@openrin/server";
import { sha256Hex } from "@openrin/server/crypto";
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
import { parseIdParam, safeJsonParse } from "@openrin/server/utils";
import { estimateHllCount, updateHll } from "./hll.ts";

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
  usesR2Spool?(env?: RinEnv): boolean;
  sanitizeRefererUrl?(
    rawReferer: string | null | undefined,
    siteOrigin?: string | null,
    currentPagePath?: string | null,
  ): string;
  prepareVisitStatement(
    db: D1Database,
    input: AnalyticsVisitSinkInput,
    env?: RinEnv,
  ): D1PreparedStatement;
  recordVisit(db: D1Database, input: AnalyticsVisitSinkInput, env?: RinEnv): Promise<void>;
  maybeCompactInBackground?(env?: RinEnv): void;
}

export type AnalyticsVisitSinkProvider = () => AnalyticsVisitSink | null;

type Context = RouterContext<ServerEnv>;
type SettingRow = { value_json: string };
type VisitResult = EntryStatsDTO | { ok: true };

interface EntryRow {
  slug: string;
  type: "post" | "page";
  pv: number | null;
  hll_data: string | null;
}

function moduleDisabled(featureId: string): never {
  throw new AppError("MODULE_DISABLED", 403, "common.moduleDisabled", { params: { featureId } });
}

async function warmModuleStates(c: Context) {
  try {
    const snapshot = await c.get("pluginHost")?.getSnapshot?.(c.env, c.get("rawDb"));
    if (typeof snapshot?.states === "object") return snapshot.states;
  } catch {
    // An unavailable warm snapshot falls back to D1.
  }
  return null;
}

async function readAnalytics(c: Context, entryId?: number, sink: AnalyticsVisitSink | null = null) {
  const db = c.get("rawDb");
  const timing = c.get("timing");
  const warm = await warmModuleStates(c);
  const forced = parseLockedEnvIds(c.env.RIN_FORCE_PLUGINS);
  const forceInsights = forced.has("analytics-insights");
  const moduleQuery = () =>
    db.prepare("SELECT value_json FROM site_settings WHERE key = 'modules.states' LIMIT 1");
  const activeSink = (raw?: string) => {
    if (!sink || forceInsights) return sink;
    const enabled = warm
      ? warm["analytics-insights"] !== false
      : sink.isEnabledFromSettingsJson(raw);
    return enabled ? sink : null;
  };

  if (entryId === undefined) {
    const settings =
      !warm && sink && !forceInsights ? await moduleQuery().first<SettingRow>() : null;
    const pageSink = activeSink(settings?.value_json) ?? moduleDisabled("analytics-insights");
    return { row: null, sink: pageSink };
  }

  const entryStmt = db
    .prepare(
      `SELECT e.slug, e.type, s.pv, s.hll_data FROM entries e
       LEFT JOIN entry_stats s ON s.entry_id = e.id
       WHERE e.id = ? AND ${PUBLIC_ENTRY_VIEWABLE_SQL} LIMIT 1`,
    )
    .bind(entryId);
  let row: EntryRow | null | undefined;
  let raw: string | undefined;
  if (!warm) {
    const modStmt = moduleQuery();
    const [settings, entries] = await timing.time("d1_read", () =>
      db.batch<SettingRow | EntryRow>([modStmt, entryStmt]),
    );
    raw = (settings?.results[0] as SettingRow | undefined)?.value_json;
    row = entries?.results[0] as EntryRow | undefined;
  }
  // Missing or malformed JSON keeps analytics enabled by default.
  const states = warm ?? safeJsonParse<Record<string, boolean> | null>(raw, null);
  if (states?.analytics === false && !forced.has("analytics")) moduleDisabled("analytics");
  if (warm) row = await timing.time("d1_read", () => entryStmt.first<EntryRow>());
  const visitSink = activeSink(raw);
  if (!row) throw new AppError("NOT_FOUND", 404, "entries.publishedNotFound");
  return { row: { ...row, id: entryId }, sink: visitSink };
}

function stats(row: EntryRow & { id: number }): EntryStatsDTO {
  return { entryId: row.id, pv: row.pv ?? 0, uv: estimateHllCount(row.hll_data ?? "") };
}

async function writeEntry(
  c: Context,
  input: AnalyticsVisitSinkInput & { entryId: number },
  sink: AnalyticsVisitSink | null,
  pv: number,
  hll: string | null,
) {
  const db = c.get("rawDb");
  const now = new Date().toISOString();
  const entryStats =
    hll === null
      ? db
          .prepare("UPDATE entry_stats SET pv = pv + 1, updated_at = ? WHERE entry_id = ?")
          .bind(now, input.entryId)
      : db
          .prepare(
            `INSERT INTO entry_stats (entry_id, pv, hll_data, updated_at) VALUES (?, ?, ?, ?)
             ON CONFLICT(entry_id) DO UPDATE SET pv = entry_stats.pv + 1,
               hll_data = excluded.hll_data, updated_at = excluded.updated_at`,
          )
          .bind(input.entryId, pv, hll, now);

  if (!sink) return entryStats.run();
  if (sink.usesR2Spool?.(c.env)) {
    return Promise.all([
      entryStats.run(),
      sink.recordVisit(db, input, c.env).catch((error) => {
        console.warn("[analytics] R2 spool visit write failed:", error);
      }),
    ]);
  }

  const bucket = sink.prepareVisitStatement(db, input, c.env);
  try {
    await db.batch([bucket, entryStats]);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!/no such table: analytics_(events|buckets)/.test(message)) throw error;
    await entryStats.run();
  }
}

export function createPublicAnalyticsRoutes(getVisitSink?: AnalyticsVisitSinkProvider) {
  const app = new Router<ServerEnv>();

  app.get("/stats/:entryId", async (c) => {
    const entryId = parseIdParam(c, "entryId", "analytics.invalidEntryId", { min: 1 });
    try {
      const { row } = await readAnalytics(c, entryId);
      c.header("Cache-Control", "no-store");
      return c.json(stats(row!));
    } catch (err) {
      if (!isMissingTableError(err)) throw err;
      c.header("Cache-Control", "no-store");
      return c.json({ entryId, pv: 0, uv: 0 } satisfies EntryStatsDTO);
    }
  });

  app.post(
    "/visit",
    rateLimit({ scope: "analytics:visit", limit: 120, windowSec: 60 }),
    validateJson(RecordVisitSchema, "analytics.invalidVisitPayload"),
    async (c) => {
      skipD1Bookmark(c);
      const timing = c.get("timing");
      const { entryId, path, referer } = c.req.valid<InferOutput<typeof RecordVisitSchema>>("json");
      const ip =
        c.req.header("cf-connecting-ip") ??
        c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ??
        "anon";
      const sink = getVisitSink?.() ?? null;
      const region = sink?.normalizeRegionKey(c.req.raw) ?? "unknown";
      const origin = c.env.SITE_ORIGIN || new URL(c.req.url).origin;
      const rawReferer = referer?.trim() || c.req.header("referer") || "";
      const { row, sink: activeSink } = await readAnalytics(c, entryId, sink);
      const pagePath = path ?? (row ? buildEntryPath(row) : "/");
      const visitInput = (): AnalyticsVisitSinkInput => ({
        pagePath,
        ip,
        region,
        referer: sink?.sanitizeRefererUrl?.(rawReferer, origin, pagePath) ?? "",
      });

      const saveVisit = async (write: () => Promise<unknown>, result: VisitResult) => {
        try {
          await timing.time("d1_write", write);
        } catch (error) {
          if (!isD1ReadOnlyOrQuotaError(error)) throw error;
          const kind = row ? "entry" : "page";
          console.warn(
            `[analytics] Skipping ${kind} visit write due to D1 read-only/quota limit:`,
            error,
          );
          c.header("Cache-Control", "no-store");
          c.header("X-Rin-Degraded", "d1-write-quota");
          return c.json({ ...(row ? stats(row) : result), degraded: true });
        }
        activeSink?.maybeCompactInBackground?.(c.env);
        c.header("Cache-Control", "no-store");
        return c.json(result);
      };

      if (!row) {
        const record = () => activeSink.recordVisit(c.get("rawDb"), visitInput(), c.env);
        return saveVisit(record, { ok: true });
      }
      const ua = c.req.header("user-agent") ?? "";
      const day = new Date().toISOString().slice(0, 10);
      const hash = await timing.time("visitor_hash", () => sha256Hex(`${ip}|${ua}|${day}`));
      const endHll = timing.start("hll");
      const pv = (row.pv ?? 0) + 1;
      const { changed, hll, estimate } = updateHll(row.hll_data ?? "", hash);
      const nextHll = !changed && row.pv !== null && row.hll_data ? null : hll;
      endHll();
      const record = () =>
        writeEntry(c, { ...visitInput(), entryId: row.id }, activeSink, pv, nextHll);
      return saveVisit(record, { entryId: row.id, pv, uv: estimate });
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
