import { bumpCacheEpoch } from "@rin/core";
import { friends, type RinDatabase } from "@rin/db";
import { eq } from "drizzle-orm";

export async function checkAllFriendsHealth(
  db: RinDatabase,
): Promise<Array<{ id: number; healthStatus: string }>> {
  const rows = await db.select().from(friends).where(eq(friends.status, "approved"));
  const results: Array<{ id: number; healthStatus: string }> = [];
  const nowIso = new Date().toISOString();

  for (const friend of rows) {
    let healthStatus = "unreachable";
    try {
      const response = await fetch(friend.siteUrl, {
        method: "HEAD",
        redirect: "follow",
        signal: AbortSignal.timeout(4000),
      });
      if (response.status >= 200 && response.status < 400) {
        healthStatus = "healthy";
      } else if (response.status === 405 || response.status === 403) {
        const getRes = await fetch(friend.siteUrl, {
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

    await db
      .update(friends)
      .set({ healthStatus, lastCheckedAt: nowIso, updatedAt: nowIso })
      .where(eq(friends.id, friend.id));
    results.push({ id: friend.id, healthStatus });
  }

  if (results.length > 0) {
    await bumpCacheEpoch(db);
  }
  return results;
}
