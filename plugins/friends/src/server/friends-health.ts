import { parseCacheEpochFromBatchResult, prepareCacheEpochBumpStatement } from "@openrin/core";
import { batchStatements, chunkArray } from "@openrin/db";
import { isBlockedRemoteHost } from "@openrin/server/utils";

const PROBE_CONCURRENCY = 6;
const MAX_HEALTH_REDIRECTS = 3;
const PROBE_DUE_INTERVAL_MS = 6 * 60 * 60 * 1000;
const REFRESH_CHECKED_AT_INTERVAL_MS = 24 * 60 * 60 * 1000;
const HEALTH_USER_AGENT = "Rin-FriendHealthCheck/1.0 (+https://github.com/openrin/rin)";

export interface CheckFriendsHealthOptions {
  selfHost?: string;
  fetchImpl?: typeof fetch;
  limit?: number;
  force?: boolean;
}

export interface FriendHealthCheckItem {
  id: number;
  healthStatus: string;
}

export interface CheckFriendsHealthBatchResult {
  checked: number;
  results: FriendHealthCheckItem[];
  hasMore: boolean;
  nextAfterId: number | null;
  cacheEpoch: number;
}

interface FriendHealthRow {
  id: number;
  site_url: string;
  health_status: string;
  last_checked_at: string | null;
}

function isSameHost(siteUrl: string, selfHost: string | undefined): boolean {
  if (!selfHost) return false;
  try {
    return new URL(siteUrl).hostname.toLowerCase() === selfHost.trim().toLowerCase();
  } catch {
    return false;
  }
}

function assertSafeProbeUrl(rawUrl: string): URL {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Disallowed protocol: ${parsed.protocol}`);
  }
  if (parsed.username || parsed.password) {
    throw new Error("Remote URL must not contain credentials");
  }
  if (isBlockedRemoteHost(parsed.hostname)) {
    throw new Error(`Blocked remote host: ${parsed.hostname}`);
  }
  return parsed;
}

async function fetchProbeWithSafeRedirects(
  rawUrl: string,
  method: "HEAD" | "GET",
  headers: Record<string, string>,
  fetchImpl: typeof fetch,
): Promise<Response> {
  let currentUrl = rawUrl;
  for (let hop = 0; hop <= MAX_HEALTH_REDIRECTS; hop += 1) {
    const parsed = assertSafeProbeUrl(currentUrl);
    const response = await fetchImpl(parsed.toString(), {
      method,
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(4000),
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      await response.body?.cancel().catch(() => {});
      if (!location) {
        return response;
      }
      if (hop === MAX_HEALTH_REDIRECTS) {
        throw new Error("Too many redirects");
      }
      currentUrl = new URL(location, parsed).toString();
      continue;
    }
    return response;
  }
  throw new Error("Too many redirects");
}

async function probeFriendUrl(
  siteUrl: string,
  fetchImpl: typeof fetch,
): Promise<"healthy" | "unreachable"> {
  const headers = { "User-Agent": HEALTH_USER_AGENT };
  try {
    const response = await fetchProbeWithSafeRedirects(siteUrl, "HEAD", headers, fetchImpl);
    await response.body?.cancel().catch(() => {});
    if (response.status >= 200 && response.status < 400) {
      return "healthy";
    }
    if (
      response.status === 405 ||
      response.status === 403 ||
      response.status === 400 ||
      response.status === 501
    ) {
      const getRes = await fetchProbeWithSafeRedirects(siteUrl, "GET", headers, fetchImpl);
      await getRes.body?.cancel().catch(() => {});
      if (getRes.ok) {
        return "healthy";
      }
    }
  } catch {
    return "unreachable";
  }
  return "unreachable";
}

async function probeAndPersistFriendRows(
  db: D1Database,
  rows: readonly FriendHealthRow[],
  options: {
    selfHost?: string;
    fetchImpl?: typeof fetch;
    force: boolean;
    nowMs: number;
  },
): Promise<{ results: FriendHealthCheckItem[]; cacheEpoch: number }> {
  if (rows.length === 0) {
    return { results: [], cacheEpoch: 0 };
  }

  const { selfHost, force, nowMs } = options;
  const fetchImpl = options.fetchImpl ?? fetch;
  const twentyFourHoursAgoMs = nowMs - REFRESH_CHECKED_AT_INTERVAL_MS;
  const results: FriendHealthCheckItem[] = new Array(rows.length);
  const changed = new Array<boolean>(rows.length).fill(false);
  let cursor = 0;
  const workerCount = Math.min(PROBE_CONCURRENCY, rows.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < rows.length) {
        const idx = cursor;
        cursor += 1;
        const friend = rows[idx]!;
        const healthStatus = isSameHost(friend.site_url, selfHost)
          ? "healthy"
          : await probeFriendUrl(friend.site_url, fetchImpl);
        results[idx] = { id: friend.id, healthStatus };
        changed[idx] = healthStatus !== friend.health_status;
      }
    }),
  );

  const nowIso = new Date(nowMs).toISOString();
  const changedHealthyIds: number[] = [];
  const changedUnreachableIds: number[] = [];
  const staleUnchangedIds: number[] = [];
  let statusChangedCount = 0;
  for (let i = 0; i < results.length; i += 1) {
    const item = results[i]!;
    if (changed[i]) {
      statusChangedCount += 1;
      if (item.healthStatus === "healthy") changedHealthyIds.push(item.id);
      else changedUnreachableIds.push(item.id);
    } else {
      const checkedMs = rows[i]?.last_checked_at ? Date.parse(rows[i]!.last_checked_at!) : NaN;
      if (force || !Number.isFinite(checkedMs) || checkedMs < twentyFourHoursAgoMs) {
        staleUnchangedIds.push(item.id);
      }
    }
  }

  const writeStmts: D1PreparedStatement[] = [];
  const pushStatusUpdates = (ids: number[], status: string) => {
    for (const chunk of chunkArray(ids, 80)) {
      const placeholders = chunk.map(() => "?").join(", ");
      writeStmts.push(
        db
          .prepare(
            `UPDATE friends SET health_status = ?, last_checked_at = ?, updated_at = ? WHERE id IN (${placeholders})`,
          )
          .bind(status, nowIso, nowIso, ...chunk),
      );
    }
  };
  pushStatusUpdates(changedHealthyIds, "healthy");
  pushStatusUpdates(changedUnreachableIds, "unreachable");
  for (const chunk of chunkArray(staleUnchangedIds, 80)) {
    const placeholders = chunk.map(() => "?").join(", ");
    writeStmts.push(
      db
        .prepare(`UPDATE friends SET last_checked_at = ? WHERE id IN (${placeholders})`)
        .bind(nowIso, ...chunk),
    );
  }
  const shouldBumpEpoch = statusChangedCount > 0;
  if (shouldBumpEpoch) {
    writeStmts.push(prepareCacheEpochBumpStatement(db, nowIso));
  }

  let cacheEpoch = 0;
  if (writeStmts.length > 0) {
    const batchRes = await batchStatements(db, writeStmts);
    if (shouldBumpEpoch) {
      cacheEpoch = parseCacheEpochFromBatchResult(batchRes.at(-1));
    }
  }
  return { results, cacheEpoch };
}

export async function checkAllFriendsHealth(
  db: D1Database,
  options?: CheckFriendsHealthOptions,
): Promise<FriendHealthCheckItem[]> {
  const limit = Math.max(1, Math.min(200, Math.floor(options?.limit ?? 20)));
  const force = options?.force === true;
  const nowMs = Date.now();
  const sixHoursAgoIso = new Date(nowMs - PROBE_DUE_INTERVAL_MS).toISOString();
  const query = force
    ? db
        .prepare(
          "SELECT id, site_url, health_status, last_checked_at FROM friends WHERE status = 'approved' ORDER BY CASE health_status WHEN 'unreachable' THEN 0 WHEN 'unknown' THEN 1 ELSE 2 END ASC, last_checked_at ASC, id ASC LIMIT ?",
        )
        .bind(limit)
    : db
        .prepare(
          "SELECT id, site_url, health_status, last_checked_at FROM friends WHERE status = 'approved' AND (last_checked_at IS NULL OR last_checked_at < ?) ORDER BY last_checked_at ASC LIMIT ?",
        )
        .bind(sixHoursAgoIso, limit);
  const res = await query.all<FriendHealthRow>();
  const { results } = await probeAndPersistFriendRows(db, res.results ?? [], {
    selfHost: options?.selfHost,
    fetchImpl: options?.fetchImpl,
    force,
    nowMs,
  });
  return results;
}

export async function checkFriendsHealthBatch(
  db: D1Database,
  options?: Omit<CheckFriendsHealthOptions, "force"> & { afterId?: number },
): Promise<CheckFriendsHealthBatchResult> {
  const limit = Math.max(1, Math.min(200, Math.floor(options?.limit ?? 20)));
  const rawAfterId = options?.afterId;
  const afterId =
    typeof rawAfterId === "number" && Number.isFinite(rawAfterId)
      ? Math.max(0, Math.floor(rawAfterId))
      : 0;
  const nowMs = Date.now();
  const res = await db
    .prepare(
      "SELECT id, site_url, health_status, last_checked_at FROM friends WHERE status = 'approved' AND id > ? ORDER BY id ASC LIMIT ?",
    )
    .bind(afterId, limit + 1)
    .all<FriendHealthRow>();
  const rawRows = res.results ?? [];
  const hasMore = rawRows.length > limit;
  const rows = hasMore ? rawRows.slice(0, limit) : rawRows;
  const { results, cacheEpoch } = await probeAndPersistFriendRows(db, rows, {
    selfHost: options?.selfHost,
    fetchImpl: options?.fetchImpl,
    force: true,
    nowMs,
  });
  return {
    checked: results.length,
    results,
    hasMore,
    nextAfterId: hasMore && rows.length > 0 ? rows[rows.length - 1]!.id : null,
    cacheEpoch,
  };
}
