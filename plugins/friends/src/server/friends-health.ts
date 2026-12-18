import { prepareCacheEpochBumpStatement } from "@openrin/core";
import { batchStatements, chunkArray } from "@openrin/db";

const PROBE_CONCURRENCY = 6;
const HEALTH_USER_AGENT = "Rin-FriendHealthCheck/1.0 (+https://github.com/openrin/rin)";

export interface CheckFriendsHealthOptions {
  selfHost?: string;
  fetchImpl?: typeof fetch;
  limit?: number;
}

function isSameHost(siteUrl: string, selfHost: string | undefined): boolean {
  if (!selfHost) return false;
  try {
    return new URL(siteUrl).hostname.toLowerCase() === selfHost.trim().toLowerCase();
  } catch {
    return false;
  }
}

async function probeFriendUrl(
  siteUrl: string,
  fetchImpl: typeof fetch,
): Promise<"healthy" | "unreachable"> {
  const headers = { "User-Agent": HEALTH_USER_AGENT };
  try {
    const response = await fetchImpl(siteUrl, {
      method: "HEAD",
      headers,
      redirect: "follow",
      signal: AbortSignal.timeout(4000),
    });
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
      const getRes = await fetchImpl(siteUrl, {
        method: "GET",
        headers,
        redirect: "follow",
        signal: AbortSignal.timeout(4000),
      });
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

export async function checkAllFriendsHealth(
  db: D1Database,
  options?: CheckFriendsHealthOptions,
): Promise<Array<{ id: number; healthStatus: string }>> {
  const limit = Math.max(1, Math.min(200, Math.floor(options?.limit ?? 20)));
  const res = await db
    .prepare(
      "SELECT id, site_url FROM friends WHERE status = 'approved' ORDER BY last_checked_at ASC LIMIT ?",
    )
    .bind(limit)
    .all<{ id: number; site_url: string }>();
  const rows = res.results ?? [];
  if (rows.length === 0) {
    return [];
  }

  const fetchImpl = options?.fetchImpl ?? fetch;
  const selfHost = options?.selfHost;
  const results: Array<{ id: number; healthStatus: string }> = new Array(rows.length);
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
      }
    }),
  );

  const nowIso = new Date().toISOString();
  const healthyIds: number[] = [];
  const unreachableIds: number[] = [];
  for (const item of results) {
    if (item.healthStatus === "healthy") healthyIds.push(item.id);
    else unreachableIds.push(item.id);
  }

  const writeStmts: D1PreparedStatement[] = [];
  const pushBulkUpdates = (ids: number[], status: string) => {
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
  pushBulkUpdates(healthyIds, "healthy");
  pushBulkUpdates(unreachableIds, "unreachable");
  writeStmts.push(prepareCacheEpochBumpStatement(db, nowIso));

  await batchStatements(db, writeStmts);
  return results;
}
