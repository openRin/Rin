import { addToHll, estimateHllCount } from "@rin/core/hll";
import type { RinEnv } from "@rin/server";
import { getFreshWarmSite } from "../lib/isolate-cache.ts";

interface EntryStatRow {
  status: string;
  pv: number | null;
  hll_data: string | null;
}

interface SettingRow {
  value_json: string;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function isAnalyticsEnabled(rawModules: string | undefined): boolean {
  if (!rawModules) return true;
  try {
    const parsed = JSON.parse(rawModules) as Record<string, unknown>;
    return parsed.analytics !== false;
  } catch {
    return true;
  }
}

export async function handleVisitFast(
  request: Request,
  env: Pick<RinEnv, "DB">,
  ctx?: Pick<ExecutionContext, "waitUntil">,
): Promise<Response> {
  let entryId = 0;
  try {
    const body = (await request.json()) as { entryId?: unknown };
    if (
      typeof body?.entryId === "number" &&
      Number.isSafeInteger(body.entryId) &&
      body.entryId > 0
    ) {
      entryId = body.entryId;
    }
  } catch {
    return jsonResponse({ error: { code: "VALIDATION_ERROR", message: "Invalid JSON body" } }, 400);
  }
  if (!entryId) {
    return jsonResponse({ error: { code: "VALIDATION_ERROR", message: "Invalid entryId" } }, 400);
  }

  const warmSite = getFreshWarmSite();
  if (warmSite && !warmSite.modules.analytics) {
    return jsonResponse(
      { error: { code: "FEATURE_DISABLED", message: "Analytics disabled" } },
      404,
    );
  }

  const entryStmt = env.DB.prepare(
    "SELECT e.status, s.pv, s.hll_data FROM entries e LEFT JOIN entry_stats s ON s.entry_id = e.id WHERE e.id = ? LIMIT 1",
  ).bind(entryId);

  let row: EntryStatRow | undefined;
  if (warmSite) {
    const res = await entryStmt.all<EntryStatRow>();
    row = res.results[0];
  } else {
    const modStmt = env.DB.prepare(
      "SELECT value_json FROM site_settings WHERE key = 'modules' LIMIT 1",
    );
    const [modRes, entryRes] = await env.DB.batch<SettingRow | EntryStatRow>([modStmt, entryStmt]);
    const rawModules = (modRes?.results[0] as SettingRow | undefined)?.value_json;
    if (!isAnalyticsEnabled(rawModules)) {
      return jsonResponse(
        { error: { code: "FEATURE_DISABLED", message: "Analytics disabled" } },
        404,
      );
    }
    row = (entryRes?.results[0] as EntryStatRow | undefined) ?? undefined;
  }

  if (row?.status !== "published") {
    return jsonResponse(
      { error: { code: "NOT_FOUND", message: "Published entry not found" } },
      404,
    );
  }

  const ip =
    request.headers.get("cf-connecting-ip") ??
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    "anon";
  const ua = request.headers.get("user-agent") ?? "";
  const day = new Date().toISOString().slice(0, 10);
  const visitorHash = await sha256Hex(`${ip}|${ua}|${day}`);

  const nextPv = (row.pv ?? 0) + 1;
  const nextHll = addToHll(row.hll_data ?? "", visitorHash);
  const uv = estimateHllCount(nextHll);
  const nowIso = new Date().toISOString();

  const writePromise = env.DB.prepare(
    "INSERT INTO entry_stats (entry_id, pv, hll_data, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(entry_id) DO UPDATE SET pv = entry_stats.pv + 1, hll_data = excluded.hll_data, updated_at = excluded.updated_at",
  )
    .bind(entryId, nextPv, nextHll, nowIso)
    .run();

  if (ctx && typeof ctx.waitUntil === "function") {
    ctx.waitUntil(writePromise);
  } else {
    await writePromise;
  }

  return jsonResponse({ entryId, pv: nextPv, uv }, 200);
}
