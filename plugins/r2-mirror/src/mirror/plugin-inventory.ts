import type { PublicSiteConfig } from "@openrin/contracts";
import type { RinEnv } from "@openrin/server";
import { collectPluginMirrorPaths } from "@openrin/web-host";
import { publicPathToR2Key } from "./paths.ts";
import type { MirrorManifest } from "./types.ts";

export async function pluginInventory(
  env: RinEnv,
  db: D1Database,
  site: PublicSiteConfig,
  previous: MirrorManifest["pluginKeys"],
) {
  async function collect(pluginId?: string) {
    try {
      return (
        (await collectPluginMirrorPaths(env, db, site, pluginId ? { pluginId } : undefined)) ?? []
      );
    } catch (err) {
      console.error("[mirror] Failed to collect plugin paths", err);
      return [];
    }
  }

  const paths = await collect();
  const unowned = new Set(paths.map(publicPathToR2Key));
  const groups: Record<string, string[]> = {};
  const baseKeys: string[] = [];
  // The SDK swallows provider exceptions. An empty result has no authority to
  // remove another provider's routes, even during a full rebuild.
  const ids = new Set([...Object.keys(previous ?? {}), ...Object.keys(site.modules)]);
  for (const id of ids) {
    if (id === "*" || site.modules[id] === false) continue;
    const owned = unowned.size ? (await collect(id)).map(publicPathToR2Key) : [];
    const keys = owned.filter((key) => unowned.has(key));
    if (keys.length) {
      groups[id] = keys;
      for (const key of keys) unowned.delete(key);
    } else if (previous?.[id]?.length) {
      groups[id] = previous[id]!;
      baseKeys.push(...groups[id]);
    }
  }
  // Legacy flat groups have no owner to confirm deletion. Migrate each key
  // whenever its provider can be identified.
  const known = new Set(Object.values(groups).flat());
  for (const key of previous?.["*"] ?? []) {
    if (known.has(key) || unowned.has(key)) continue;
    unowned.add(key);
    baseKeys.push(key);
  }
  if (unowned.size) groups["*"] = [...unowned];
  return { paths, baseKeys, pluginKeys: Object.keys(groups).length ? groups : undefined };
}
