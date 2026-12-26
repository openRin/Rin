import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { buildEntryPath } from "@openrin/blog-core/contracts";
import { Router } from "@openrin/contracts/router";
import type { ServerEnv } from "@openrin/server";
import { handleAppError } from "@openrin/server/errors";
import { serverTimingMiddleware } from "@openrin/server/timing";
import { registerAnalyticsServerErrors } from "../i18n/server-errors.ts";
import { estimateHllCount, updateHll } from "../server/hll.ts";
import {
  type AnalyticsVisitSink,
  type AnalyticsVisitSinkInput,
  createPublicAnalyticsApp,
  createPublicAnalyticsRoutes,
} from "../server/routes-public.ts";

registerAnalyticsServerErrors();

const ROUTES_BASE = "https://blog.example/api/v1/analytics";

interface StmtCall {
  sql: string;
  args: unknown[];
}

interface BatchCall {
  statements: StmtCall[];
}

type FaultOp = "first" | "run" | "all" | "batch";

interface FaultRule {
  op: FaultOp;
  sqlIncludes?: string;
  error: Error;
  times?: number;
}

interface RawStmt {
  _sql: string;
  _args: unknown[];
  bind(...values: unknown[]): RawStmt;
  first(colName?: string): Promise<unknown>;
  all(): Promise<unknown>;
  run(): Promise<unknown>;
  raw(): Promise<unknown[]>;
}

function isSelectSql(sql: string): boolean {
  return /^\s*(SELECT|WITH)\b/i.test(sql);
}

function resultMeta(changes: number, lastRowId: number) {
  return {
    duration: 0,
    size_after: 0,
    rows_read: 0,
    rows_written: changes,
    last_row_id: lastRowId,
    changed_db: changes > 0,
    changes,
  };
}

function createRecordingD1() {
  const sqlite = new Database(":memory:");
  sqlite.exec(`
    CREATE TABLE entries (
      id INTEGER PRIMARY KEY,
      slug TEXT NOT NULL,
      type TEXT NOT NULL DEFAULT 'post',
      status TEXT NOT NULL DEFAULT 'draft',
      published_at TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
    CREATE TABLE entry_stats (
      entry_id INTEGER PRIMARY KEY,
      pv INTEGER NOT NULL DEFAULT 0,
      hll_data TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
    CREATE TABLE site_settings (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL
    );
    CREATE TABLE analytics_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      path TEXT NOT NULL,
      ip TEXT NOT NULL,
      region TEXT NOT NULL,
      referer TEXT NOT NULL DEFAULT '',
      entry_id INTEGER
    );
  `);

  const firstCalls: StmtCall[] = [];
  const runCalls: StmtCall[] = [];
  const allCalls: StmtCall[] = [];
  const batchCalls: BatchCall[] = [];
  const faults: FaultRule[] = [];

  function consumeFault(op: FaultOp, sqls: string[]): void {
    const idx = faults.findIndex(
      (rule) =>
        rule.op === op &&
        (rule.sqlIncludes === undefined || sqls.some((sql) => sql.includes(rule.sqlIncludes!))) &&
        (rule.times === undefined || rule.times > 0),
    );
    if (idx === -1) return;
    const rule = faults[idx]!;
    if (rule.times !== undefined) {
      rule.times -= 1;
      if (rule.times <= 0) faults.splice(idx, 1);
    }
    throw rule.error;
  }

  function execSelect<T>(sql: string, args: unknown[]): T[] {
    return sqlite.prepare(sql).all(...(args as [])) as T[];
  }

  function makeStmt(sql: string, boundArgs: unknown[]): RawStmt {
    const stmt: RawStmt = {
      _sql: sql,
      _args: boundArgs,
      bind(...values: unknown[]) {
        return makeStmt(sql, [...values]);
      },
      async first<T = unknown>(colName?: string) {
        firstCalls.push({ sql, args: [...boundArgs] });
        consumeFault("first", [sql]);
        const row = sqlite.prepare(sql).get(...(boundArgs as [])) as Record<string, unknown> | null;
        if (!row) return null;
        return (colName ? (row[colName] ?? null) : row) as T | null;
      },
      async all() {
        allCalls.push({ sql, args: [...boundArgs] });
        consumeFault("all", [sql]);
        if (!isSelectSql(sql)) {
          const info = sqlite.prepare(sql).run(...(boundArgs as []));
          return {
            results: [],
            success: true,
            meta: resultMeta(Number(info.changes), Number(info.lastInsertRowid)),
          };
        }
        const results = execSelect(sql, boundArgs);
        return { results, success: true, meta: resultMeta(0, 0) };
      },
      async run() {
        runCalls.push({ sql, args: [...boundArgs] });
        consumeFault("run", [sql]);
        const info = sqlite.prepare(sql).run(...(boundArgs as []));
        return {
          results: [],
          success: true,
          meta: resultMeta(Number(info.changes), Number(info.lastInsertRowid)),
        };
      },
      async raw() {
        return execSelect<unknown[]>(sql, boundArgs);
      },
    };
    return stmt;
  }

  const d1 = {
    prepare(sql: string) {
      return makeStmt(sql, []) as unknown as D1PreparedStatement;
    },
    async batch<T = unknown>(statements: D1PreparedStatement[]) {
      const rawStmts = statements as unknown as RawStmt[];
      batchCalls.push({
        statements: rawStmts.map((s) => ({ sql: s._sql, args: [...s._args] })),
      });
      consumeFault(
        "batch",
        rawStmts.map((s) => s._sql),
      );
      const runBatch = sqlite.transaction(() =>
        rawStmts.map((s) => {
          if (isSelectSql(s._sql)) {
            return {
              results: execSelect<T>(s._sql, s._args),
              success: true,
              meta: resultMeta(0, 0),
            };
          }
          const info = sqlite.prepare(s._sql).run(...(s._args as []));
          return {
            results: [] as T[],
            success: true,
            meta: resultMeta(Number(info.changes), Number(info.lastInsertRowid)),
          };
        }),
      );
      return runBatch();
    },
    async exec(query: string) {
      sqlite.exec(query);
      return { count: 1, duration: 0 };
    },
  };

  return {
    sqlite,
    d1: d1 as unknown as D1Database,
    firstCalls,
    runCalls,
    allCalls,
    batchCalls,
    faults,
    resetCalls() {
      firstCalls.length = 0;
      runCalls.length = 0;
      allCalls.length = 0;
      batchCalls.length = 0;
    },
    insertEntry(input: {
      id: number;
      slug?: string;
      type?: "post" | "page";
      status?: string;
      publishedAt?: string | null;
    }) {
      sqlite
        .prepare(
          "INSERT INTO entries (id, slug, type, status, published_at) VALUES (?, ?, ?, ?, ?)",
        )
        .run(
          input.id,
          input.slug ?? `entry-${input.id}`,
          input.type ?? "post",
          input.status ?? "published",
          input.publishedAt === undefined ? "2000-01-01T00:00:00.000Z" : input.publishedAt,
        );
    },
    setModulesStates(valueJson: string | undefined) {
      sqlite.prepare("DELETE FROM site_settings WHERE key = 'modules.states'").run();
      if (valueJson !== undefined) {
        sqlite
          .prepare("INSERT INTO site_settings (key, value_json) VALUES ('modules.states', ?)")
          .run(valueJson);
      }
    },
    getEntryStat(entryId: number) {
      return queryOne<{ pv: number; hll_data: string }>(
        "SELECT pv, hll_data FROM entry_stats WHERE entry_id = ?",
        entryId,
      );
    },
    queryOne<T>(sql: string, ...args: unknown[]): T | null {
      return queryOne<T>(sql, ...args);
    },
    queryAll<T>(sql: string, ...args: unknown[]): T[] {
      return execSelect<T>(sql, args);
    },
  };

  function queryOne<T>(sql: string, ...args: unknown[]): T | null {
    return (sqlite.prepare(sql).get(...(args as [])) as T | null) ?? null;
  }
}

function warmPluginHost(states?: Record<string, boolean>) {
  return {
    getSnapshot: async () => (states ? { states } : {}),
  };
}

const throwingPluginHost = {
  getSnapshot: async (): Promise<never> => {
    throw new Error("warm snapshot unavailable");
  },
};

function createSinkSpy() {
  const calls = {
    normalizeRegionKey: [] as Request[],
    sanitizeRefererUrl: [] as Array<[string | null | undefined, string | null, string | null]>,
    isEnabledFromSettingsJson: [] as Array<string | undefined>,
    prepareVisitStatement: [] as AnalyticsVisitSinkInput[],
    recordVisit: [] as AnalyticsVisitSinkInput[],
    maybeCompactInBackground: [] as Array<ServerEnv["Bindings"] | undefined>,
    usesR2Spool: [] as Array<ServerEnv["Bindings"] | undefined>,
  };
  const state = {
    insightsEnabled: true,
    region: "US:CA",
    usesSpool: false,
    onRecordVisit: undefined as
      | ((db: D1Database, input: AnalyticsVisitSinkInput) => Promise<void> | void)
      | undefined,
  };

  const sink: AnalyticsVisitSink = {
    isEnabledFromSettingsJson(rawJson) {
      calls.isEnabledFromSettingsJson.push(rawJson);
      if (!rawJson) return state.insightsEnabled;
      try {
        const parsed = JSON.parse(rawJson) as Record<string, unknown>;
        if (parsed["analytics-insights"] === false) return false;
        return state.insightsEnabled;
      } catch {
        return state.insightsEnabled;
      }
    },
    normalizeRegionKey(request) {
      calls.normalizeRegionKey.push(request);
      return state.region;
    },
    usesR2Spool(env) {
      calls.usesR2Spool.push(env);
      return state.usesSpool;
    },
    sanitizeRefererUrl(rawReferer, siteOrigin, currentPagePath) {
      calls.sanitizeRefererUrl.push([rawReferer, siteOrigin ?? null, currentPagePath ?? null]);
      return `safe:${rawReferer ?? ""}`;
    },
    prepareVisitStatement(db, input) {
      calls.prepareVisitStatement.push(input);
      return db
        .prepare(
          "INSERT INTO analytics_events (path, ip, region, referer, entry_id) VALUES (?, ?, ?, ?, ?)",
        )
        .bind(input.pagePath, input.ip, input.region, input.referer ?? "", input.entryId ?? null);
    },
    async recordVisit(db, input) {
      calls.recordVisit.push(input);
      await state.onRecordVisit?.(db, input);
    },
    maybeCompactInBackground(env) {
      calls.maybeCompactInBackground.push(env);
    },
  };

  return { sink, calls, state };
}

interface PluginHostLike {
  getSnapshot: (env?: unknown, db?: unknown) => Promise<unknown>;
}

interface HarnessOptions {
  sink?: AnalyticsVisitSink | null;
  pluginHost?: PluginHostLike | null;
  fullApp?: boolean;
}

function createHarness(opts: HarnessOptions = {}) {
  const db = createRecordingD1();
  const sinkProvider = opts.sink !== undefined ? () => opts.sink ?? null : undefined;
  const env = { DB: db.d1 } as unknown as ServerEnv["Bindings"];
  const withPluginHost = Boolean(opts.pluginHost);

  let app: Router<ServerEnv>;
  if (opts.fullApp) {
    app = createPublicAnalyticsApp(sinkProvider);
    if (withPluginHost) {
      app.use("*", async (c, next) => {
        c.set("pluginHost" as never, opts.pluginHost as never);
        await next();
      });
    }
  } else {
    app = new Router<ServerEnv>();
    app.onError(handleAppError);
    app.use("*", serverTimingMiddleware);
    app.use("*", async (c, next) => {
      if (opts.pluginHost) c.set("pluginHost" as never, opts.pluginHost as never);
      await next();
    });
    app.route("/api/v1/analytics", createPublicAnalyticsRoutes(sinkProvider));
  }

  const mergeEnv = (extra?: Record<string, unknown>) =>
    ({ ...env, ...extra }) as unknown as ServerEnv["Bindings"];

  return {
    db,
    app,
    getStats(
      entryId: string | number,
      requestOpts?: { headers?: Record<string, string>; env?: Record<string, unknown> },
    ) {
      return app.request(
        `${ROUTES_BASE}/stats/${entryId}`,
        { method: "GET", headers: requestOpts?.headers },
        mergeEnv(requestOpts?.env),
      );
    },
    postVisit(
      body: unknown,
      requestOpts?: { headers?: Record<string, string>; env?: Record<string, unknown> },
    ) {
      return app.request(
        `${ROUTES_BASE}/visit`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", ...requestOpts?.headers },
          body: typeof body === "string" ? body : JSON.stringify(body),
        },
        mergeEnv(requestOpts?.env),
      );
    },
    request(path: string, init?: RequestInit, envExtra?: Record<string, unknown>) {
      const url = path.startsWith("http") ? path : `${ROUTES_BASE}${path}`;
      return app.request(url, init, mergeEnv(envExtra));
    },
  };
}

interface ErrorPayloadBody {
  error: {
    code: string;
    message?: string;
    messageKey?: string;
    params?: Record<string, unknown>;
  };
}

interface StatsBody {
  entryId: number;
  pv: number;
  uv: number;
  degraded?: boolean;
}

async function json<T>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

describe("GET /stats/:entryId invariants", () => {
  test("rejects invalid, zero, negative and non-numeric entryIds with 400 before touching D1", async () => {
    const h = createHarness({ pluginHost: warmPluginHost({ analytics: true }) });
    for (const rawId of [
      "0",
      "-1",
      "-42",
      "abc",
      "1.5",
      "1e2",
      "0x10",
      "NaN",
      "Infinity",
      "9007199254740993",
      "+1",
    ]) {
      const res = await h.getStats(rawId);
      expect(res.status).toBe(400);
      const body = await json<ErrorPayloadBody>(res);
      expect(body.error.code).toBe("BAD_REQUEST");
    }
    expect(h.db.firstCalls).toHaveLength(0);
    expect(h.db.batchCalls).toHaveLength(0);
    expect(h.db.runCalls).toHaveLength(0);
  });

  test("warm pluginHost path skips site_settings (1 first, 0 batch) and returns 200", async () => {
    const h = createHarness({ pluginHost: warmPluginHost({ analytics: true }) });
    h.db.insertEntry({ id: 7 });
    const res = await h.getStats(7);
    expect(res.status).toBe(200);
    expect(await json<StatsBody>(res)).toEqual({ entryId: 7, pv: 0, uv: 0 });
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(h.db.firstCalls).toHaveLength(1);
    expect(h.db.batchCalls).toHaveLength(0);
    expect(h.db.firstCalls[0]!.sql).toContain("FROM entries");
    const allSql = [...h.db.firstCalls, ...h.db.allCalls].map((c) => c.sql).join(" ");
    expect(allSql).not.toContain("site_settings");
  });

  test("warm states analytics:false returns 403 MODULE_DISABLED unless RIN_FORCE_PLUGINS includes analytics", async () => {
    const blocked = createHarness({
      pluginHost: warmPluginHost({ analytics: false }),
    });
    blocked.db.insertEntry({ id: 7 });
    const res = await blocked.getStats(7);
    expect(res.status).toBe(403);
    const body = await json<ErrorPayloadBody>(res);
    expect(body.error.code).toBe("MODULE_DISABLED");
    expect(body.error.params).toEqual({ featureId: "analytics" });
    expect(blocked.db.firstCalls).toHaveLength(0);
    expect(blocked.db.batchCalls).toHaveLength(0);

    for (const force of ["analytics", "other-plugin,analytics", "other-plugin\nanalytics"]) {
      const forced = createHarness({ pluginHost: warmPluginHost({ analytics: false }) });
      forced.db.insertEntry({ id: 7 });
      const forcedRes = await forced.getStats(7, { env: { RIN_FORCE_PLUGINS: force } });
      expect(forcedRes.status).toBe(200);
      expect(await json<StatsBody>(forcedRes)).toEqual({ entryId: 7, pv: 0, uv: 0 });
      expect(forced.db.firstCalls).toHaveLength(1);
      expect(forced.db.batchCalls).toHaveLength(0);
    }
  });

  test("throwing pluginHost.getSnapshot falls back to cold batch([modStmt, entryStmt]) path", async () => {
    const enabled = createHarness({ pluginHost: throwingPluginHost });
    enabled.db.insertEntry({ id: 5 });
    enabled.db.setModulesStates('{"analytics":true}');
    const res = await enabled.getStats(5);
    expect(res.status).toBe(200);
    expect(await json<StatsBody>(res)).toEqual({ entryId: 5, pv: 0, uv: 0 });
    expect(enabled.db.batchCalls).toHaveLength(1);
    expect(enabled.db.batchCalls[0]!.statements).toHaveLength(2);
    expect(enabled.db.batchCalls[0]!.statements[0]!.sql).toContain("site_settings");
    expect(enabled.db.batchCalls[0]!.statements[1]!.sql).toContain("FROM entries");
    expect(enabled.db.firstCalls).toHaveLength(0);

    const disabled = createHarness({ pluginHost: throwingPluginHost });
    disabled.db.insertEntry({ id: 5 });
    disabled.db.setModulesStates('{"analytics":false}');
    const disabledRes = await disabled.getStats(5);
    expect(disabledRes.status).toBe(403);
    expect(disabled.db.batchCalls).toHaveLength(1);
  });

  test("cold DB path uses 1 batch RTT, honors analytics:false (unless forced), tolerates bad/missing JSON", async () => {
    const disabled = createHarness();
    disabled.db.insertEntry({ id: 3 });
    disabled.db.setModulesStates('{"analytics":false}');
    const disabledRes = await disabled.getStats(3);
    expect(disabledRes.status).toBe(403);
    expect((await json<ErrorPayloadBody>(disabledRes)).error.params).toEqual({
      featureId: "analytics",
    });
    expect(disabled.db.batchCalls).toHaveLength(1);
    expect(disabled.db.batchCalls[0]!.statements).toHaveLength(2);
    expect(disabled.db.firstCalls).toHaveLength(0);

    const forced = createHarness();
    forced.db.insertEntry({ id: 3 });
    forced.db.setModulesStates('{"analytics":false}');
    const forcedRes = await forced.getStats(3, { env: { RIN_FORCE_PLUGINS: "analytics" } });
    expect(forcedRes.status).toBe(200);

    const malformed = createHarness();
    malformed.db.insertEntry({ id: 3 });
    malformed.db.setModulesStates("{not-valid-json");
    const malformedRes = await malformed.getStats(3);
    expect(malformedRes.status).toBe(200);
    expect(malformed.db.batchCalls).toHaveLength(1);

    const missingRow = createHarness();
    missingRow.db.insertEntry({ id: 3 });
    const missingRes = await missingRow.getStats(3);
    expect(missingRes.status).toBe(200);
    expect(missingRow.db.batchCalls).toHaveLength(1);

    const nonObjectHost = createHarness({ pluginHost: warmPluginHost(undefined) });
    nonObjectHost.db.insertEntry({ id: 3 });
    expect((await nonObjectHost.getStats(3)).status).toBe(200);
    expect(nonObjectHost.db.batchCalls).toHaveLength(1);
  });

  test("missing, draft, or future published_at entries return 404; past/null published_at allowed", async () => {
    const h = createHarness({ pluginHost: warmPluginHost({ analytics: true }) });
    h.db.insertEntry({ id: 1, status: "draft", publishedAt: "2000-01-01T00:00:00.000Z" });
    h.db.insertEntry({ id: 2, status: "published", publishedAt: "2999-01-01T00:00:00.000Z" });
    h.db.insertEntry({ id: 3, status: "published", publishedAt: null });
    h.db.insertEntry({ id: 4, status: "published", publishedAt: "2001-02-03T04:05:06.000Z" });

    for (const id of [999, 1, 2]) {
      const res = await h.getStats(id);
      expect(res.status).toBe(404);
      expect((await json<ErrorPayloadBody>(res)).error.code).toBe("NOT_FOUND");
      expect(res.headers.get("Cache-Control")).toBeNull();
    }
    for (const id of [3, 4]) {
      expect((await h.getStats(id)).status).toBe(200);
    }
  });

  test("returns pv/uv defaults without entry_stats, uv>0 from hll_data, and Cache-Control no-store", async () => {
    const h = createHarness({ pluginHost: warmPluginHost({ analytics: true }) });
    h.db.insertEntry({ id: 10 });
    h.db.insertEntry({ id: 11 });

    const emptyRes = await h.getStats(10);
    expect(emptyRes.status).toBe(200);
    expect(emptyRes.headers.get("Cache-Control")).toBe("no-store");
    expect(await json<StatsBody>(emptyRes)).toEqual({ entryId: 10, pv: 0, uv: 0 });

    let hll = "";
    for (const seed of ["alpha", "beta", "gamma"]) {
      const hex = Array.from({ length: 64 }, (_, i) =>
        (seed.charCodeAt(i % seed.length) + i * 7).toString(16).slice(0, 1),
      ).join("");
      const out = updateHll(hll, hex);
      hll = out.hll;
    }
    const expectedUv = estimateHllCount(hll);
    expect(expectedUv).toBeGreaterThan(0);
    h.db.sqlite
      .prepare("INSERT INTO entry_stats (entry_id, pv, hll_data) VALUES (?, ?, ?)")
      .run(11, 37, hll);

    const hllRes = await h.getStats(11);
    expect(hllRes.status).toBe(200);
    expect(hllRes.headers.get("Cache-Control")).toBe("no-store");
    expect(await json<StatsBody>(hllRes)).toEqual({ entryId: 11, pv: 37, uv: expectedUv });
  });
});

describe("POST /visit page-only invariants (entryId === undefined)", () => {
  test("validates payload and returns 400 on invalid JSON, types, or missing path", async () => {
    const sinkSpy = createSinkSpy();
    const h = createHarness({
      sink: sinkSpy.sink,
      pluginHost: warmPluginHost({ analytics: true, "analytics-insights": true }),
    });
    const invalidBodies: unknown[] = [
      "{bad-json",
      "",
      "null",
      "[]",
      {},
      { path: "" },
      { path: "   " },
      { path: 123 },
      { path: null },
      { path: "x".repeat(257) },
      { path: "/", referer: 42 },
      { path: "/", referer: "x".repeat(513) },
      { path: "/", entryId: 0 },
      { path: "/", entryId: -2 },
      { path: "/", entryId: 1.5 },
      { path: "/", entryId: "1" },
    ];
    for (const body of invalidBodies) {
      const res = await h.postVisit(body);
      expect(res.status).toBe(400);
      expect((await json<ErrorPayloadBody>(res)).error.code).toBe("VALIDATION_ERROR");
    }
    expect(sinkSpy.calls.recordVisit).toHaveLength(0);
    expect(sinkSpy.calls.maybeCompactInBackground).toHaveLength(0);
    expect(h.db.firstCalls).toHaveLength(0);
    expect(h.db.batchCalls).toHaveLength(0);
  });

  test("returns 403 MODULE_DISABLED for analytics-insights when sink is null (warm and cold)", async () => {
    for (const pluginHost of [
      warmPluginHost({ analytics: true, "analytics-insights": true }),
      null,
    ]) {
      const h = createHarness({ sink: null, pluginHost });
      const res = await h.postVisit({ path: "/" });
      expect(res.status).toBe(403);
      const body = await json<ErrorPayloadBody>(res);
      expect(body.error.code).toBe("MODULE_DISABLED");
      expect(body.error.params).toEqual({ featureId: "analytics-insights" });
      expect(h.db.firstCalls).toHaveLength(0);
      expect(h.db.batchCalls).toHaveLength(0);
    }
  });

  test("returns 403 when analytics-insights disabled (warm/cold) and allows via RIN_FORCE_PLUGINS", async () => {
    const warmDisabled = createHarness({
      sink: createSinkSpy().sink,
      pluginHost: warmPluginHost({ analytics: true, "analytics-insights": false }),
    });
    const warmRes = await warmDisabled.postVisit({ path: "/" });
    expect(warmRes.status).toBe(403);
    expect((await json<ErrorPayloadBody>(warmRes)).error.params).toEqual({
      featureId: "analytics-insights",
    });
    expect(warmDisabled.db.firstCalls).toHaveLength(0);
    expect(warmDisabled.db.batchCalls).toHaveLength(0);

    const coldSpy = createSinkSpy();
    const coldDisabled = createHarness({ sink: coldSpy.sink });
    coldDisabled.db.setModulesStates('{"analytics":true,"analytics-insights":false}');
    const coldRes = await coldDisabled.postVisit({ path: "/" });
    expect(coldRes.status).toBe(403);
    expect(coldSpy.calls.isEnabledFromSettingsJson).toEqual([
      '{"analytics":true,"analytics-insights":false}',
    ]);
    expect(coldDisabled.db.firstCalls).toHaveLength(1);
    expect(coldDisabled.db.firstCalls[0]!.sql).toContain("site_settings");
    expect(coldDisabled.db.batchCalls).toHaveLength(0);
    expect(coldSpy.calls.recordVisit).toHaveLength(0);

    const warmForcedSpy = createSinkSpy();
    const warmForced = createHarness({
      sink: warmForcedSpy.sink,
      pluginHost: warmPluginHost({ analytics: true, "analytics-insights": false }),
    });
    const warmForcedRes = await warmForced.postVisit(
      { path: "/forced" },
      { env: { RIN_FORCE_PLUGINS: "other,analytics-insights" } },
    );
    expect(warmForcedRes.status).toBe(200);
    expect(await json(warmForcedRes)).toEqual({ ok: true });
    expect(warmForcedSpy.calls.recordVisit).toHaveLength(1);

    const coldForcedSpy = createSinkSpy();
    const coldForced = createHarness({ sink: coldForcedSpy.sink });
    coldForced.db.setModulesStates('{"analytics-insights":false}');
    const coldForcedRes = await coldForced.postVisit(
      { path: "/" },
      { env: { RIN_FORCE_PLUGINS: "analytics-insights" } },
    );
    expect(coldForcedRes.status).toBe(200);
    expect(coldForced.db.firstCalls).toHaveLength(0);
    expect(coldForced.db.batchCalls).toHaveLength(0);
    expect(coldForcedSpy.calls.recordVisit).toHaveLength(1);
    expect(coldForcedSpy.calls.isEnabledFromSettingsJson).toHaveLength(0);

    const analyticsOnlyForce = createHarness({
      sink: createSinkSpy().sink,
      pluginHost: warmPluginHost({ analytics: true, "analytics-insights": false }),
    });
    const analyticsOnlyRes = await analyticsOnlyForce.postVisit(
      { path: "/" },
      { env: { RIN_FORCE_PLUGINS: "analytics" } },
    );
    expect(analyticsOnlyRes.status).toBe(403);

    const nullSinkForced = createHarness({
      sink: null,
      pluginHost: warmPluginHost({ analytics: true, "analytics-insights": true }),
    });
    expect(
      (
        await nullSinkForced.postVisit(
          { path: "/" },
          { env: { RIN_FORCE_PLUGINS: "analytics-insights" } },
        )
      ).status,
    ).toBe(403);
  });

  test("cold missing modules.states row defaults insights enabled via sink parser", async () => {
    const spy = createSinkSpy();
    const h = createHarness({ sink: spy.sink });
    const res = await h.postVisit({ path: "/cold-default" });
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ ok: true });
    expect(spy.calls.isEnabledFromSettingsJson).toEqual([undefined]);
    expect(spy.calls.recordVisit).toHaveLength(1);
    expect(h.db.batchCalls).toHaveLength(0);
  });

  test("IP priority cf-connecting-ip > first trimmed x-forwarded-for > anon, region from normalizeRegionKey", async () => {
    const spy = createSinkSpy();
    spy.state.region = "JP:13";
    const h = createHarness({
      sink: spy.sink,
      pluginHost: warmPluginHost({ analytics: true, "analytics-insights": true }),
    });

    const res1 = await h.postVisit(
      { path: "/ip1" },
      {
        headers: {
          "CF-Connecting-IP": "203.0.113.10",
          "X-Forwarded-For": " 198.51.100.1 , 10.0.0.1",
        },
      },
    );
    expect(res1.status).toBe(200);
    expect(res1.headers.get("Cache-Control")).toBe("no-store");
    expect(await json(res1)).toEqual({ ok: true });

    await h.postVisit(
      { path: "/ip2" },
      { headers: { "X-Forwarded-For": " 198.51.100.22 , 10.0.0.2" } },
    );
    await h.postVisit({ path: "/ip3" });

    expect(spy.calls.recordVisit.map((c) => c.ip)).toEqual([
      "203.0.113.10",
      "198.51.100.22",
      "anon",
    ]);
    expect(spy.calls.recordVisit.every((c) => c.region === "JP:13")).toBe(true);
    expect(spy.calls.recordVisit.every((c) => c.entryId === undefined)).toBe(true);
    expect(spy.calls.normalizeRegionKey).toHaveLength(3);
    expect(spy.calls.normalizeRegionKey[0]).toBeInstanceOf(Request);
    expect(spy.calls.recordVisit.map((c) => c.pagePath)).toEqual(["/ip1", "/ip2", "/ip3"]);
  });

  test("rawReferer, siteOrigin and referer sanitization priorities are honored", async () => {
    const spy = createSinkSpy();
    const h = createHarness({
      sink: spy.sink,
      pluginHost: warmPluginHost({ analytics: true, "analytics-insights": true }),
    });

    await h.postVisit(
      { path: "/a", referer: "  https://body.example/post  " },
      {
        headers: { Referer: "https://header.example/from-header" },
        env: { SITE_ORIGIN: "https://origin.example" },
      },
    );
    await h.postVisit(
      { path: "/b", referer: "   " },
      {
        headers: { Referer: "https://header.example/fallback" },
        env: { SITE_ORIGIN: "https://origin.example" },
      },
    );
    await h.postVisit({ path: "/c" }, { env: { SITE_ORIGIN: "https://origin.example" } });

    expect(spy.calls.sanitizeRefererUrl).toEqual([
      ["https://body.example/post", "https://origin.example", "/a"],
      ["https://header.example/fallback", "https://origin.example", "/b"],
      ["", "https://origin.example", "/c"],
    ]);
    expect(spy.calls.recordVisit.map((c) => c.referer)).toEqual([
      "safe:https://body.example/post",
      "safe:https://header.example/fallback",
      "safe:",
    ]);
    expect(spy.calls.recordVisit.map((c) => c.pagePath)).toEqual(["/a", "/b", "/c"]);

    const noSanitizeSpy = createSinkSpy();
    delete noSanitizeSpy.sink.sanitizeRefererUrl;
    const defaultOrigin = createHarness({
      sink: noSanitizeSpy.sink,
      pluginHost: warmPluginHost({ analytics: true, "analytics-insights": true }),
    });
    const res = await defaultOrigin.postVisit(
      { path: "/origin-check" },
      { headers: { Referer: "https://header.example/x" } },
    );
    expect(res.status).toBe(200);
    expect(noSanitizeSpy.calls.recordVisit[0]!.referer).toBe("");
    const s2 = createSinkSpy();
    const originSpy = createHarness({
      sink: s2.sink,
      pluginHost: warmPluginHost({ analytics: true, "analytics-insights": true }),
    });
    await originSpy.postVisit(
      { path: "/origin-check" },
      { headers: { Referer: "https://header.example/x" } },
    );
    expect(s2.calls.sanitizeRefererUrl[0]).toEqual([
      "https://header.example/x",
      "https://blog.example",
      "/origin-check",
    ]);
  });

  test("calls recordVisit and maybeCompactInBackground with env and returns no-store { ok: true }", async () => {
    const spy = createSinkSpy();
    const h = createHarness({
      sink: spy.sink,
      pluginHost: warmPluginHost({ analytics: true, "analytics-insights": true }),
    });
    const res = await h.postVisit({ path: "/" });
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ ok: true });
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(spy.calls.recordVisit).toHaveLength(1);
    expect(spy.calls.maybeCompactInBackground).toHaveLength(1);
    expect(spy.calls.maybeCompactInBackground[0]).toMatchObject({ DB: h.db.d1 });
  });

  test("D1 read-only/quota error returns degraded 200 without maybeCompactInBackground; non-quota error -> 500", async () => {
    for (const err of [
      new Error("D1_ERROR: daily row write limit exceeded"),
      new Error("attempt to write a readonly database"),
      new Error("SQLITE_READONLY: database is read-only"),
    ]) {
      const spy = createSinkSpy();
      spy.state.onRecordVisit = async () => {
        throw err;
      };
      const h = createHarness({
        sink: spy.sink,
        pluginHost: warmPluginHost({ analytics: true, "analytics-insights": true }),
      });
      const res = await h.postVisit({ path: "/quota" });
      expect(res.status).toBe(200);
      expect(await json(res)).toEqual({ ok: true, degraded: true });
      expect(res.headers.get("X-Rin-Degraded")).toBe("d1-write-quota");
      expect(res.headers.get("Cache-Control")).toBe("no-store");
      expect(spy.calls.recordVisit).toHaveLength(1);
      expect(spy.calls.maybeCompactInBackground).toHaveLength(0);
    }

    const failingSpy = createSinkSpy();
    failingSpy.state.onRecordVisit = async () => {
      throw new Error("SQLITE_BUSY: database is locked");
    };
    const failing = createHarness({
      sink: failingSpy.sink,
      pluginHost: warmPluginHost({ analytics: true, "analytics-insights": true }),
    });
    const failRes = await failing.postVisit({ path: "/boom" });
    expect(failRes.status).toBe(500);
    expect((await json<ErrorPayloadBody>(failRes)).error.code).toBe("INTERNAL_ERROR");
    expect(failRes.headers.get("X-Rin-Degraded")).toBeNull();
    expect(failingSpy.calls.maybeCompactInBackground).toHaveLength(0);
  });
});

describe("POST /visit entry invariants (entryId !== undefined)", () => {
  test("warm and cold analytics:false return 403 unless analytics forced in RIN_FORCE_PLUGINS", async () => {
    const warm = createHarness({ pluginHost: warmPluginHost({ analytics: false }) });
    warm.db.insertEntry({ id: 1 });
    const warmRes = await warm.postVisit({ entryId: 1 });
    expect(warmRes.status).toBe(403);
    expect((await json<ErrorPayloadBody>(warmRes)).error.params).toEqual({
      featureId: "analytics",
    });
    expect(warm.db.firstCalls).toHaveLength(0);
    expect(warm.db.batchCalls).toHaveLength(0);
    expect(warm.db.getEntryStat(1)).toBeNull();

    const cold = createHarness();
    cold.db.insertEntry({ id: 1 });
    cold.db.setModulesStates('{"analytics":false,"analytics-insights":true}');
    const coldRes = await cold.postVisit({ entryId: 1 });
    expect(coldRes.status).toBe(403);
    expect(cold.db.batchCalls).toHaveLength(1);
    expect(cold.db.getEntryStat(1)).toBeNull();

    const warmForced = createHarness({
      pluginHost: warmPluginHost({ analytics: false, "analytics-insights": false }),
    });
    warmForced.db.insertEntry({ id: 1 });
    const warmForcedRes = await warmForced.postVisit(
      { entryId: 1 },
      { env: { RIN_FORCE_PLUGINS: "analytics" } },
    );
    expect(warmForcedRes.status).toBe(200);
    expect((await json<StatsBody>(warmForcedRes)).pv).toBe(1);

    const coldForced = createHarness();
    coldForced.db.insertEntry({ id: 1 });
    coldForced.db.setModulesStates('{"analytics":false}');
    const coldForcedRes = await coldForced.postVisit(
      { entryId: 1 },
      { env: { RIN_FORCE_PLUGINS: "other analytics" } },
    );
    expect(coldForcedRes.status).toBe(200);
    expect(coldForced.db.getEntryStat(1)?.pv).toBe(1);

    const wrongForce = createHarness({
      sink: createSinkSpy().sink,
      pluginHost: warmPluginHost({ analytics: false, "analytics-insights": false }),
    });
    wrongForce.db.insertEntry({ id: 1 });
    expect(
      (
        await wrongForce.postVisit(
          { entryId: 1 },
          { env: { RIN_FORCE_PLUGINS: "analytics-insights" } },
        )
      ).status,
    ).toBe(403);
  });

  test("disabled analytics-insights (warm/cold) disables sink silently without failing entry stats", async () => {
    const warmSpy = createSinkSpy();
    const warm = createHarness({
      sink: warmSpy.sink,
      pluginHost: warmPluginHost({ analytics: true, "analytics-insights": false }),
    });
    warm.db.insertEntry({ id: 4 });
    const warmRes = await warm.postVisit({ entryId: 4 });
    expect(warmRes.status).toBe(200);
    expect(await json<StatsBody>(warmRes)).toEqual({ entryId: 4, pv: 1, uv: 1 });
    expect(warm.db.getEntryStat(4)?.pv).toBe(1);
    expect(warmSpy.calls.prepareVisitStatement).toHaveLength(0);
    expect(warmSpy.calls.recordVisit).toHaveLength(0);
    expect(warmSpy.calls.maybeCompactInBackground).toHaveLength(0);

    const coldSpy = createSinkSpy();
    const cold = createHarness({ sink: coldSpy.sink });
    cold.db.insertEntry({ id: 5 });
    cold.db.setModulesStates('{"analytics":true,"analytics-insights":false}');
    const coldRes = await cold.postVisit({ entryId: 5 });
    expect(coldRes.status).toBe(200);
    expect((await json<StatsBody>(coldRes)).pv).toBe(1);
    expect(cold.db.getEntryStat(5)?.pv).toBe(1);
    expect(coldSpy.calls.prepareVisitStatement).toHaveLength(0);
    expect(coldSpy.calls.recordVisit).toHaveLength(0);
    expect(coldSpy.calls.maybeCompactInBackground).toHaveLength(0);

    const forcedSpy = createSinkSpy();
    forcedSpy.state.usesSpool = true;
    const forced = createHarness({
      sink: forcedSpy.sink,
      pluginHost: warmPluginHost({ analytics: true, "analytics-insights": false }),
    });
    forced.db.insertEntry({ id: 6 });
    const forcedRes = await forced.postVisit(
      { entryId: 6 },
      { env: { RIN_FORCE_PLUGINS: "analytics-insights" } },
    );
    expect(forcedRes.status).toBe(200);
    expect(forcedSpy.calls.recordVisit).toHaveLength(1);
    expect(forcedSpy.calls.maybeCompactInBackground).toHaveLength(1);
  });

  test("missing, draft and future entries return 404 and write nothing to entry_stats", async () => {
    const h = createHarness({ pluginHost: warmPluginHost({ analytics: true }) });
    h.db.insertEntry({ id: 21, status: "draft", publishedAt: "2000-01-01T00:00:00.000Z" });
    h.db.insertEntry({ id: 22, status: "published", publishedAt: "2999-01-01T00:00:00.000Z" });

    for (const entryId of [4040, 21, 22]) {
      const res = await h.postVisit({ entryId });
      expect(res.status).toBe(404);
      expect((await json<ErrorPayloadBody>(res)).error.code).toBe("NOT_FOUND");
      expect(h.db.getEntryStat(entryId)).toBeNull();
    }
    expect(h.db.runCalls).toHaveLength(0);
    expect(h.db.batchCalls).toHaveLength(0);

    const cold = createHarness();
    cold.db.insertEntry({ id: 21, status: "draft" });
    expect((await cold.postVisit({ entryId: 21 })).status).toBe(404);
    expect(cold.db.batchCalls).toHaveLength(1);
    expect(cold.db.runCalls).toHaveLength(0);
  });

  test("first visit inserts entry_stats with hll, same-visitor repeat updates only pv, new IP/UA updates hll", async () => {
    const h = createHarness({ pluginHost: warmPluginHost({ analytics: true }) });
    h.db.insertEntry({ id: 1, slug: "hello" });

    const r1 = await h.postVisit(
      { entryId: 1 },
      { headers: { "CF-Connecting-IP": "203.0.113.10", "User-Agent": "UA-One/1.0" } },
    );
    expect(r1.status).toBe(200);
    expect(r1.headers.get("Cache-Control")).toBe("no-store");
    expect(await json<StatsBody>(r1)).toEqual({ entryId: 1, pv: 1, uv: 1 });
    const stat1 = h.db.getEntryStat(1)!;
    expect(stat1.pv).toBe(1);
    expect(stat1.hll_data.length).toBeGreaterThan(0);
    expect(h.db.runCalls.some((c) => c.sql.includes("INSERT INTO entry_stats"))).toBe(true);

    h.db.resetCalls();
    const r2 = await h.postVisit(
      { entryId: 1 },
      { headers: { "CF-Connecting-IP": "203.0.113.10", "User-Agent": "UA-One/1.0" } },
    );
    expect(r2.status).toBe(200);
    expect(await json<StatsBody>(r2)).toEqual({ entryId: 1, pv: 2, uv: 1 });
    expect(h.db.runCalls).toHaveLength(1);
    expect(h.db.runCalls[0]!.sql).toContain("UPDATE entry_stats SET pv = pv + 1");
    expect(h.db.runCalls[0]!.sql).not.toContain("hll_data");
    expect(h.db.getEntryStat(1)).toEqual({ pv: 2, hll_data: stat1.hll_data });

    const r3 = await h.postVisit(
      { entryId: 1 },
      { headers: { "CF-Connecting-IP": "203.0.113.99", "User-Agent": "UA-One/1.0" } },
    );
    const body3 = await json<StatsBody>(r3);
    expect(body3.pv).toBe(3);
    expect(body3.uv).toBeGreaterThan(1);
    const stat3 = h.db.getEntryStat(1)!;
    expect(stat3.hll_data).not.toBe(stat1.hll_data);

    const r4 = await h.postVisit(
      { entryId: 1 },
      { headers: { "CF-Connecting-IP": "203.0.113.99", "User-Agent": "UA-Two/2.0" } },
    );
    const body4 = await json<StatsBody>(r4);
    expect(body4.pv).toBe(4);
    expect(body4.uv).toBeGreaterThan(body3.uv);
    expect(h.db.getEntryStat(1)!.hll_data).not.toBe(stat3.hll_data);
  });

  test("default pagePath uses buildEntryPath for post/page and explicit path overrides", async () => {
    const spy = createSinkSpy();
    spy.state.usesSpool = true;
    const h = createHarness({
      sink: spy.sink,
      pluginHost: warmPluginHost({ analytics: true, "analytics-insights": true }),
    });
    h.db.insertEntry({ id: 31, slug: "my-post", type: "post" });
    h.db.insertEntry({ id: 32, slug: "about-us", type: "page" });

    await h.postVisit({ entryId: 31 }, { headers: { "CF-Connecting-IP": "198.51.100.1" } });
    await h.postVisit({ entryId: 32 }, { headers: { "CF-Connecting-IP": "198.51.100.2" } });
    await h.postVisit(
      { entryId: 31, path: "  /custom/explicit-path  " },
      { headers: { "CF-Connecting-IP": "198.51.100.3" } },
    );

    const expectedPostPath = buildEntryPath({ id: 31, slug: "my-post", type: "post" });
    const expectedPagePath = buildEntryPath({ id: 32, slug: "about-us", type: "page" });
    expect(expectedPagePath).toBe("/about-us");
    expect(spy.calls.recordVisit.map((c) => c.pagePath)).toEqual([
      expectedPostPath,
      expectedPagePath,
      "/custom/explicit-path",
    ]);
    expect(spy.calls.recordVisit.map((c) => c.entryId)).toEqual([31, 32, 31]);
    expect(spy.calls.sanitizeRefererUrl.map((c) => c[2])).toEqual([
      expectedPostPath,
      expectedPagePath,
      "/custom/explicit-path",
    ]);
  });

  test("sink === null writes entry_stats only via run() with no sink batch", async () => {
    const h = createHarness({ sink: null, pluginHost: warmPluginHost({ analytics: true }) });
    h.db.insertEntry({ id: 1 });

    const res1 = await h.postVisit(
      { entryId: 1 },
      { headers: { "CF-Connecting-IP": "203.0.113.1", "User-Agent": "UA" } },
    );
    expect(res1.status).toBe(200);
    expect((await json<StatsBody>(res1)).pv).toBe(1);
    expect(h.db.batchCalls).toHaveLength(0);
    expect(h.db.runCalls).toHaveLength(1);
    expect(h.db.runCalls[0]!.sql).toContain("INSERT INTO entry_stats");

    const res2 = await h.postVisit(
      { entryId: 1 },
      { headers: { "CF-Connecting-IP": "203.0.113.1", "User-Agent": "UA" } },
    );
    expect((await json<StatsBody>(res2)).pv).toBe(2);
    expect(h.db.batchCalls).toHaveLength(0);
    expect(h.db.getEntryStat(1)?.pv).toBe(2);
  });

  test("usesR2Spool true runs entry_stats and recordVisit concurrently without D1 batch; recordVisit rejection still 200", async () => {
    const spy = createSinkSpy();
    spy.state.usesSpool = true;
    const h = createHarness({
      sink: spy.sink,
      pluginHost: warmPluginHost({ analytics: true, "analytics-insights": true }),
    });
    h.db.insertEntry({ id: 50 });

    const res = await h.postVisit(
      { entryId: 50 },
      { headers: { "CF-Connecting-IP": "203.0.113.50", "User-Agent": "R2UA" } },
    );
    expect(res.status).toBe(200);
    const body1 = await json<StatsBody>(res);
    expect(body1).toEqual({ entryId: 50, pv: 1, uv: 1 });
    expect(h.db.getEntryStat(50)?.pv).toBe(1);
    expect(h.db.batchCalls).toHaveLength(0);
    expect(spy.calls.usesR2Spool).toHaveLength(1);
    expect(spy.calls.prepareVisitStatement).toHaveLength(0);
    expect(spy.calls.recordVisit).toHaveLength(1);
    expect(spy.calls.recordVisit[0]).toMatchObject({
      entryId: 50,
      ip: "203.0.113.50",
      region: "US:CA",
    });
    expect(spy.calls.maybeCompactInBackground).toHaveLength(1);

    spy.state.onRecordVisit = async () => {
      throw new Error("R2 spool endpoint unreachable");
    };
    const failSpoolRes = await h.postVisit(
      { entryId: 50 },
      { headers: { "CF-Connecting-IP": "203.0.113.51", "User-Agent": "R2UA" } },
    );
    expect(failSpoolRes.status).toBe(200);
    const failBody = await json<StatsBody>(failSpoolRes);
    expect(failBody.pv).toBe(2);
    expect(failBody.uv).toBeGreaterThanOrEqual(body1.uv);
    expect(failBody.degraded).toBeUndefined();
    expect(h.db.getEntryStat(50)?.pv).toBe(2);
    expect(h.db.batchCalls).toHaveLength(0);
    expect(spy.calls.recordVisit).toHaveLength(2);
  });

  test("standard D1 sink batches [bucketStmt, entryStatsStmt] in 1 write RTT and calls maybeCompactInBackground", async () => {
    const spy = createSinkSpy();
    delete spy.sink.usesR2Spool;
    const h = createHarness({
      sink: spy.sink,
      pluginHost: warmPluginHost({ analytics: true, "analytics-insights": true }),
    });
    h.db.insertEntry({ id: 60, slug: "batch-post", type: "post" });

    const res = await h.postVisit(
      { entryId: 60, referer: "https://ref.example/page" },
      { headers: { "CF-Connecting-IP": "203.0.113.60", "User-Agent": "BatchUA" } },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const body = await json<StatsBody>(res);
    expect(body.pv).toBe(1);
    expect(body.uv).toBe(1);
    expect(spy.calls.prepareVisitStatement).toHaveLength(1);
    expect(spy.calls.recordVisit).toHaveLength(0);
    expect(h.db.batchCalls).toHaveLength(1);
    expect(h.db.batchCalls[0]!.statements).toHaveLength(2);
    const batchSqls = h.db.batchCalls[0]!.statements.map((s) => s.sql);
    expect(batchSqls[0]).toContain("analytics_events");
    expect(batchSqls[1]).toContain("INSERT INTO entry_stats");
    expect(h.db.runCalls).toHaveLength(0);
    const stored = h.db.getEntryStat(60);
    expect(stored?.pv).toBe(1);
    expect(stored?.hll_data).toBeTruthy();
    expect(h.db.queryAll("SELECT * FROM analytics_events")).toHaveLength(1);
    expect(spy.calls.maybeCompactInBackground).toHaveLength(1);
  });

  test("standard D1 sink falls back to entryStatsStmt.run() ONLY on missing analytics tables", async () => {
    for (const table of ["analytics_events", "analytics_buckets"]) {
      const spy = createSinkSpy();
      const h = createHarness({
        sink: spy.sink,
        pluginHost: warmPluginHost({ analytics: true, "analytics-insights": true }),
      });
      h.db.insertEntry({ id: 70 });
      h.db.faults.push({
        op: "batch",
        sqlIncludes: "entry_stats",
        times: 1,
        error: new Error(`D1_ERROR: no such table: ${table}`),
      });

      const res = await h.postVisit(
        { entryId: 70 },
        { headers: { "CF-Connecting-IP": `203.0.113.${table.length}` } },
      );
      expect(res.status).toBe(200);
      expect((await json<StatsBody>(res)).pv).toBe(1);
      expect(h.db.batchCalls).toHaveLength(1);
      expect(h.db.runCalls).toHaveLength(1);
      expect(h.db.runCalls[0]!.sql).toContain("INSERT INTO entry_stats");
      expect(h.db.getEntryStat(70)?.pv).toBe(1);
      expect(spy.calls.maybeCompactInBackground).toHaveLength(1);

      const nextRes = await h.postVisit(
        { entryId: 70 },
        { headers: { "CF-Connecting-IP": `203.0.114.${table.length}` } },
      );
      expect(nextRes.status).toBe(200);
      expect((await json<StatsBody>(nextRes)).pv).toBe(2);
      expect(h.db.batchCalls).toHaveLength(2);
      expect(h.db.getEntryStat(70)?.pv).toBe(2);
    }

    const otherErrSpy = createSinkSpy();
    const otherErr = createHarness({
      sink: otherErrSpy.sink,
      pluginHost: warmPluginHost({ analytics: true, "analytics-insights": true }),
    });
    otherErr.db.insertEntry({ id: 71 });
    otherErr.db.faults.push({
      op: "batch",
      sqlIncludes: "entry_stats",
      times: 1,
      error: new Error("SQLITE_BUSY: database is locked"),
    });
    const failRes = await otherErr.postVisit({ entryId: 71 });
    expect(failRes.status).toBe(500);
    expect((await json<ErrorPayloadBody>(failRes)).error.code).toBe("INTERNAL_ERROR");
    expect(otherErr.db.batchCalls).toHaveLength(1);
    expect(otherErr.db.runCalls).toHaveLength(0);
    expect(otherErr.db.getEntryStat(71)).toBeNull();
    expect(otherErrSpy.calls.maybeCompactInBackground).toHaveLength(0);
  });

  test("D1 read-only/quota error returns previous pv/uv degraded 200 and skips compaction (sink null and standard sink)", async () => {
    const prevHll = updateHll(
      "",
      "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    ).hll;
    const prevUv = estimateHllCount(prevHll);

    const nullSink = createHarness({ sink: null, pluginHost: warmPluginHost({ analytics: true }) });
    nullSink.db.insertEntry({ id: 80 });
    nullSink.db.sqlite
      .prepare("INSERT INTO entry_stats (entry_id, pv, hll_data) VALUES (?, ?, ?)")
      .run(80, 42, prevHll);
    nullSink.db.faults.push({
      op: "run",
      sqlIncludes: "entry_stats",
      error: new Error("attempt to write a readonly database"),
    });
    const nullRes = await nullSink.postVisit({ entryId: 80 });
    expect(nullRes.status).toBe(200);
    expect(await json<StatsBody>(nullRes)).toEqual({
      entryId: 80,
      pv: 42,
      uv: prevUv,
      degraded: true,
    });
    expect(nullRes.headers.get("X-Rin-Degraded")).toBe("d1-write-quota");
    expect(nullRes.headers.get("Cache-Control")).toBe("no-store");
    expect(nullSink.db.getEntryStat(80)?.pv).toBe(42);

    const stdSpy = createSinkSpy();
    const stdSink = createHarness({
      sink: stdSpy.sink,
      pluginHost: warmPluginHost({ analytics: true, "analytics-insights": true }),
    });
    stdSink.db.insertEntry({ id: 81 });
    stdSink.db.sqlite
      .prepare("INSERT INTO entry_stats (entry_id, pv, hll_data) VALUES (?, ?, ?)")
      .run(81, 15, prevHll);
    stdSink.db.faults.push({
      op: "batch",
      sqlIncludes: "entry_stats",
      error: new Error("D1_ERROR: daily row write limit exceeded"),
    });
    const stdRes = await stdSink.postVisit({ entryId: 81 });
    expect(stdRes.status).toBe(200);
    expect(await json<StatsBody>(stdRes)).toEqual({
      entryId: 81,
      pv: 15,
      uv: prevUv,
      degraded: true,
    });
    expect(stdRes.headers.get("X-Rin-Degraded")).toBe("d1-write-quota");
    expect(stdRes.headers.get("Cache-Control")).toBe("no-store");
    expect(stdSink.db.runCalls).toHaveLength(0);
    expect(stdSink.db.getEntryStat(81)?.pv).toBe(15);
    expect(stdSpy.calls.maybeCompactInBackground).toHaveLength(0);

    const r2Spy = createSinkSpy();
    r2Spy.state.usesSpool = true;
    const r2Quota = createHarness({
      sink: r2Spy.sink,
      pluginHost: warmPluginHost({ analytics: true, "analytics-insights": true }),
    });
    r2Quota.db.insertEntry({ id: 82 });
    r2Quota.db.faults.push({
      op: "run",
      sqlIncludes: "entry_stats",
      error: new Error("D1_ERROR: daily row write limit exceeded"),
    });
    const r2Res = await r2Quota.postVisit({ entryId: 82 });
    expect(r2Res.status).toBe(200);
    expect(await json<StatsBody>(r2Res)).toEqual({
      entryId: 82,
      pv: 0,
      uv: 0,
      degraded: true,
    });
    expect(r2Spy.calls.maybeCompactInBackground).toHaveLength(0);
  });
});

describe("createPublicAnalyticsApp invariants", () => {
  test("emits Server-Timing and serves stats and visit endpoints under /api/v1/analytics", async () => {
    const spy = createSinkSpy();
    const h = createHarness({
      sink: spy.sink,
      pluginHost: warmPluginHost({ analytics: true }),
      fullApp: true,
    });
    h.db.insertEntry({ id: 1, slug: "app-entry" });
    const statsRes = await h.request("/stats/1");
    expect(statsRes.status).toBe(200);
    expect(await json<StatsBody>(statsRes)).toEqual({ entryId: 1, pv: 0, uv: 0 });
    expect(statsRes.headers.get("Server-Timing")).toBeTruthy();
    expect(statsRes.headers.get("Timing-Allow-Origin")).toBe("*");

    const visitRes = await h.request("/visit", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.200" },
      body: JSON.stringify({ entryId: 1 }),
    });
    expect(visitRes.status).toBe(200);
    expect((await json<StatsBody>(visitRes)).pv).toBe(1);
    expect(visitRes.headers.get("Server-Timing")).toBeTruthy();

    const pageVisitRes = await h.request("/visit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: "/" }),
    });
    expect(pageVisitRes.status).toBe(200);
    expect(await json(pageVisitRes)).toEqual({ ok: true });
    expect(pageVisitRes.headers.get("Server-Timing")).toBeTruthy();
    expect(spy.calls.recordVisit).toHaveLength(1);
    expect(spy.calls.prepareVisitStatement).toHaveLength(1);
  });

  test("returns localized NOT_FOUND JSON with Server-Timing on unknown paths", async () => {
    const h = createHarness({ fullApp: true });
    const resEn = await h.request("/does-not-exist");
    expect(resEn.status).toBe(404);
    const bodyEn = await json<ErrorPayloadBody>(resEn);
    expect(bodyEn.error.code).toBe("NOT_FOUND");
    expect(bodyEn.error.messageKey).toBe("common.endpointNotFound");
    expect(bodyEn.error.message).toBe("API endpoint not found");
    expect(resEn.headers.get("Server-Timing")).toBeTruthy();

    const resZh = await h.request("/also-missing", {
      headers: { "Accept-Language": "zh-CN" },
    });
    expect(resZh.status).toBe(404);
    expect((await json<ErrorPayloadBody>(resZh)).error.message).toBe("API 接口不存在");

    const resRoot = await h.request("https://blog.example/nowhere");
    expect(resRoot.status).toBe(404);
    expect((await json<ErrorPayloadBody>(resRoot)).error.code).toBe("NOT_FOUND");
  });

  test("formats AppError via handleAppError (400 invalid id, localized 403 moduleDisabled)", async () => {
    const spy = createSinkSpy();
    const h = createHarness({
      sink: spy.sink,
      pluginHost: warmPluginHost({ analytics: false, "analytics-insights": false }),
      fullApp: true,
    });

    const badIdRes = await h.request("/stats/not-a-number");
    expect(badIdRes.status).toBe(400);
    const badIdBody = await json<ErrorPayloadBody>(badIdRes);
    expect(badIdBody.error.code).toBe("BAD_REQUEST");
    expect(badIdBody.error.message).toBe("Invalid entryId");
    expect(badIdRes.headers.get("Server-Timing")).toBeTruthy();

    const modRes = await h.request("/stats/1");
    expect(modRes.status).toBe(403);
    const modBody = await json<ErrorPayloadBody>(modRes);
    expect(modBody.error.code).toBe("MODULE_DISABLED");
    expect(modBody.error.message).toBe('Feature module "analytics" is disabled');
    expect(modBody.error.params).toEqual({ featureId: "analytics" });

    const insightsModRes = await h.request("/visit", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Accept-Language": "zh-CN" },
      body: JSON.stringify({ path: "/" }),
    });
    expect(insightsModRes.status).toBe(403);
    const insightsBody = await json<ErrorPayloadBody>(insightsModRes);
    expect(insightsBody.error.code).toBe("MODULE_DISABLED");
    expect(insightsBody.error.params).toEqual({ featureId: "analytics-insights" });
    expect(insightsBody.error.message).toBe("功能模块“analytics-insights”未启用");
  });

  test("formats non-AppError failures via handleAppError as 500 INTERNAL_ERROR", async () => {
    const spy = createSinkSpy();
    spy.state.onRecordVisit = async () => {
      throw new Error("unexpected non-quota failure");
    };
    const h = createHarness({
      sink: spy.sink,
      pluginHost: warmPluginHost({ analytics: true, "analytics-insights": true }),
      fullApp: true,
    });
    const res = await h.request(
      "/visit",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: "/" }),
      },
      { RIN_FORCE_PLUGINS: "analytics-insights" },
    );
    expect(res.status).toBe(500);
    const body = await json<ErrorPayloadBody>(res);
    expect(body.error.code).toBe("INTERNAL_ERROR");
    expect(body.error.message).toBeTruthy();
  });

  test("GET /stats/:entryId returns zeroed stats when entry_stats table is missing", async () => {
    const h = createHarness({
      pluginHost: warmPluginHost({ analytics: true }),
      fullApp: true,
    });
    h.db.faults.push({
      op: "first",
      sqlIncludes: "entry_stats",
      error: new Error("D1_ERROR: no such table: entry_stats"),
    });
    const res = await h.request("/stats/42");
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await json<StatsBody>(res)).toEqual({ entryId: 42, pv: 0, uv: 0 });
  });
});
