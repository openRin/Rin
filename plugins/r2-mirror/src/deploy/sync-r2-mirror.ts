export {
  ensureMirrorBootstrapIndex,
  ensureR2Bucket,
  ensureR2CustomDomain,
  type MirrorProvisionResult,
  purgeZoneUrls,
  type ResolvedZone,
  resolveZoneForDomain,
} from "./cf-r2-mirror-api.ts";
export {
  computeClientAssetsFingerprint,
  readClientManifestAssetHash,
  type TriggerDeployRefreshParams,
  type TriggerDeployRefreshResult,
  triggerDeployMirrorRefreshIfNeeded,
} from "./lib-r2-deploy-refresh.ts";

import {
  buildMirrorZoneCacheRule,
  buildMirrorZoneTransformRules,
  ensureMirrorZoneRules,
  type MirrorZoneRulePayload,
  normalizeExtraWorkerRoutes,
} from "./lib-r2-zone-rules.ts";

export {
  buildMirrorZoneCacheRule,
  buildMirrorZoneTransformRules,
  ensureMirrorZoneRules,
  type MirrorZoneRulePayload,
  normalizeExtraWorkerRoutes,
};

export interface MirrorConfigResolution {
  mirrorDomains: string[];
  siteBucketName: string | null;
}

function normalizeMirrorDomain(raw: string): string {
  return raw
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/.*$/, "")
    .toLowerCase();
}

export const MIRROR_R2_BINDINGS = new Set(["SITE_BUCKET", "MIRROR_BUCKET"]);

export function resolveMirrorConfig(
  env: Record<string, string | undefined>,
  workerName: string,
  remoteBindings: ReadonlyArray<{ type: string; name: string; bucket_name?: string }> = [],
): MirrorConfigResolution {
  const rawDomains = env.SITE_DOMAIN?.trim() || env.WORKER_MIRROR_DOMAINS?.trim() || "";
  const mirrorDomains = rawDomains.split(",").map(normalizeMirrorDomain).filter(Boolean);

  const remoteMirrorBinding = remoteBindings.find(
    (b) => b.type === "r2_bucket" && MIRROR_R2_BINDINGS.has(b.name) && b.bucket_name,
  );
  const explicitBucket = env.SITE_BUCKET_NAME?.trim();
  const siteBucketName =
    explicitBucket ||
    remoteMirrorBinding?.bucket_name?.trim() ||
    (mirrorDomains.length > 0 ? `${workerName}-site` : null);

  return { mirrorDomains, siteBucketName };
}

export function assertDistinctMirrorBucket(
  r2Buckets?: ReadonlyArray<{ binding?: string; bucket_name?: string }>,
): void {
  if (!Array.isArray(r2Buckets) || r2Buckets.length === 0) return;
  const mediaBuckets = new Set<string>();
  const mirrorBuckets: Array<{ binding: string; name: string }> = [];
  for (const entry of r2Buckets) {
    const binding = entry.binding?.trim() ?? "";
    const name = entry.bucket_name?.trim().toLowerCase() ?? "";
    if (!binding || !name) continue;
    if (MIRROR_R2_BINDINGS.has(binding)) {
      mirrorBuckets.push({ binding, name });
    } else {
      mediaBuckets.add(name);
    }
  }
  for (const mirror of mirrorBuckets) {
    if (mediaBuckets.has(mirror.name)) {
      throw new Error(
        `R2 bucket isolation error: "${mirror.binding}" cannot share bucket "${mirror.name}" with a media R2 bucket. Bind two independent R2 buckets (e.g. MEDIA_BUCKET for media assets and SITE_BUCKET for static HTML mirror cache).`,
      );
    }
  }
}

export function inferZoneName(domain: string): string {
  const parts = domain.trim().toLowerCase().split(".").filter(Boolean);
  return parts.length >= 2 ? parts.slice(-2).join(".") : domain.trim().toLowerCase();
}

export function buildMirrorWorkerRoutes(
  domains: readonly string[],
  zoneNameOverride?: string,
  extraWorkerRoutes?: readonly string[],
): Array<{ pattern: string; zone_name: string }> {
  const extras = normalizeExtraWorkerRoutes(extraWorkerRoutes);
  return domains.flatMap((d) => {
    const host = d.trim();
    const zone_name = zoneNameOverride || inferZoneName(host);
    const routes: Array<{ pattern: string; zone_name: string }> = [
      { pattern: `${host}/api/*`, zone_name },
      { pattern: `${host}/blob/*`, zone_name },
      { pattern: `${host}/assets/*`, zone_name },
      { pattern: `${host}/fonts/*`, zone_name },
      { pattern: `${host}/admin/*`, zone_name },
    ];
    for (const route of extras) {
      routes.push({
        pattern: route.endsWith("/") ? `${host}${route}*` : `${host}${route}`,
        zone_name,
      });
    }
    return routes;
  });
}
