import { readdirSync, statSync } from "node:fs";
import { extname, relative, resolve } from "node:path";
import { uploadCollectedMirrorAssets } from "./lib-r2-upload.ts";

export {
  ensureMirrorBootstrapIndex,
  ensureR2Bucket,
  ensureR2CustomDomain,
  type MirrorProvisionResult,
  purgeZoneUrls,
  type ResolvedZone,
  resolveZoneForDomain,
} from "./cf-r2-mirror-api.ts";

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

export interface MirrorAssetFile {
  key: string;
  absPath: string;
  contentType: string;
  cacheControl: string;
}

export {
  buildMirrorZoneCacheRule,
  buildMirrorZoneTransformRules,
  ensureMirrorZoneRules,
  type MirrorZoneRulePayload,
} from "./lib-r2-zone-rules.ts";

const MIME_BY_EXT: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
};

const SKIP_ENTRIES = new Set(["_headers", ".assetsignore", ".vite"]);
export const MIRROR_R2_BINDINGS = new Set(["SITE_BUCKET", "MIRROR_BUCKET"]);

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

function resolveAssetCacheControl(key: string): string {
  if (key.startsWith("assets/") || key.startsWith("fonts/") || key.startsWith("admin/assets/")) {
    return "public, max-age=31536000, immutable";
  }
  if (key === "admin/index.html" || key.endsWith(".html")) {
    return "no-cache, must-revalidate";
  }
  return "public, max-age=3600";
}

export function collectMirrorAssetFiles(clientDistDir: string): MirrorAssetFile[] {
  const results: MirrorAssetFile[] = [];
  function walk(dir: string) {
    for (const entry of readdirSync(dir)) {
      if (SKIP_ENTRIES.has(entry)) continue;
      const absPath = resolve(dir, entry);
      const st = statSync(absPath);
      if (st.isDirectory()) {
        walk(absPath);
        continue;
      }
      const key = relative(clientDistDir, absPath).replace(/\\/g, "/");
      const contentType = MIME_BY_EXT[extname(key).toLowerCase()] ?? "application/octet-stream";
      results.push({ key, absPath, contentType, cacheControl: resolveAssetCacheControl(key) });
    }
  }
  walk(clientDistDir);
  return results.sort((a, b) => a.key.localeCompare(b.key));
}

export function inferZoneName(domain: string): string {
  const parts = domain.trim().toLowerCase().split(".").filter(Boolean);
  return parts.length >= 2 ? parts.slice(-2).join(".") : domain.trim().toLowerCase();
}

export function buildMirrorWorkerRoutes(
  domains: readonly string[],
  zoneNameOverride?: string,
): Array<{ pattern: string; zone_name: string }> {
  return domains.flatMap((d) => {
    const host = d.trim();
    const zone_name = zoneNameOverride || inferZoneName(host);
    return [
      { pattern: `${host}/api/*`, zone_name },
      { pattern: `${host}/blob/*`, zone_name },
    ];
  });
}

export async function uploadMirrorAssets(params: {
  clientDistDir: string;
  bucketName: string;
  accountId?: string;
  apiToken?: string;
  root: string;
  fetchImpl?: typeof fetch;
  concurrency?: number;
  maxRetries?: number;
  retryBaseDelayMs?: number;
}): Promise<number> {
  return uploadCollectedMirrorAssets(collectMirrorAssetFiles(params.clientDistDir), params);
}

if ((import.meta as { main?: boolean }).main) {
  const root = process.cwd();
  const { siteBucketName } = resolveMirrorConfig(
    process.env,
    process.env.WORKER_NAME?.trim() || "rin-next",
  );
  if (!siteBucketName) {
    throw new Error(
      "SITE_BUCKET_NAME or SITE_DOMAIN is required to upload static assets to the R2 mirror bucket.",
    );
  }
  const uploaded = await uploadMirrorAssets({
    clientDistDir: resolve(root, ".rin/dist/web/client"),
    bucketName: siteBucketName,
    accountId: process.env.CLOUDFLARE_ACCOUNT_ID?.trim(),
    apiToken: process.env.CLOUDFLARE_API_TOKEN?.trim(),
    root,
  });
  console.log(`Uploaded ${uploaded} static asset(s) to R2 mirror bucket "${siteBucketName}".`);
}
