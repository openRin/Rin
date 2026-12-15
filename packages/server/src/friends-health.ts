import { bumpCacheEpoch } from "@openrin/core";
import { findMany, updateRow } from "@openrin/db";

export async function checkAllFriendsHealth(
  db: D1Database,
): Promise<Array<{ id: number; healthStatus: string }>> {
  const rows = await findMany(db, "friends", { where: { status: "approved" } });
  const results: Array<{ id: number; healthStatus: string }> = [];
  const nowIso = new Date().toISOString();

  for (const friend of rows) {
    let healthStatus = "unreachable";
    try {
      const response = await fetch(friend.site_url, {
        method: "HEAD",
        redirect: "follow",
        signal: AbortSignal.timeout(4000),
      });
      if (response.status >= 200 && response.status < 400) {
        healthStatus = "healthy";
      } else if (response.status === 405 || response.status === 403) {
        const getRes = await fetch(friend.site_url, {
          method: "GET",
          redirect: "follow",
          signal: AbortSignal.timeout(4000),
        });
        if (getRes.ok) {
          healthStatus = "healthy";
        }
      }
    } catch {
      healthStatus = "unreachable";
    }

    await updateRow(
      db,
      "friends",
      { health_status: healthStatus, last_checked_at: nowIso, updated_at: nowIso },
      { id: friend.id },
    );
    results.push({ id: friend.id, healthStatus });
  }

  if (results.length > 0) {
    await bumpCacheEpoch(db);
  }
  return results;
}
