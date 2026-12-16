import { prepareCacheEpochBumpStatement } from "@openrin/core";

const PROBE_CONCURRENCY = 6;
const UPDATE_CHUNK_SIZE = 500;

async function probeFriendUrl(siteUrl: string): Promise<"healthy" | "unreachable"> {
  try {
    const response = await fetch(siteUrl, {
      method: "HEAD",
      redirect: "follow",
      signal: AbortSignal.timeout(4000),
    });
    if (response.status >= 200 && response.status < 400) {
      return "healthy";
    }
    if (response.status === 405 || response.status === 403) {
      const getRes = await fetch(siteUrl, {
        method: "GET",
        redirect: "follow",
        signal: AbortSignal.timeout(4000),
      });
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
): Promise<Array<{ id: number; healthStatus: string }>> {
  const res = await db
    .prepare("SELECT id, site_url FROM friends WHERE status = 'approved'")
    .all<{ id: number; site_url: string }>();
  const rows = res.results ?? [];
  if (rows.length === 0) {
    return [];
  }

  const results: Array<{ id: number; healthStatus: string }> = new Array(rows.length);
  let cursor = 0;
  const workerCount = Math.min(PROBE_CONCURRENCY, rows.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < rows.length) {
        const idx = cursor;
        cursor += 1;
        const friend = rows[idx]!;
        const healthStatus = await probeFriendUrl(friend.site_url);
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
    for (let i = 0; i < ids.length; i += UPDATE_CHUNK_SIZE) {
      const chunk = ids.slice(i, i + UPDATE_CHUNK_SIZE);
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

  await db.batch(writeStmts);
  return results;
}
