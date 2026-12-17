import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { extname, relative, resolve } from "node:path";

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

export interface MirrorZoneRulePayload {
  description: string;
  expression: string;
  action: string;
  action_parameters: Record<string, unknown>;
  enabled: boolean;
}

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
const RIN_RULE_TAG = "[rin-mirror]";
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

function buildHostCondition(domains: readonly string[]): string {
  const quoted = domains.map((d) => `"${d.trim()}"`).join(" ");
  return `http.host in {${quoted}}`;
}

export function buildMirrorZoneTransformRules(domains: readonly string[]): MirrorZoneRulePayload[] {
  const hostCond = buildHostCondition(domains);
  return [
    {
      description: `${RIN_RULE_TAG} Admin SPA index rewrite`,
      expression: `(${hostCond} and starts_with(http.request.uri.path, "/admin/") and not starts_with(http.request.uri.path, "/admin/assets/") and not ends_with(http.request.uri.path, ".html"))`,
      action: "rewrite",
      action_parameters: { uri: { path: { value: "/admin/index.html" } } },
      enabled: true,
    },
    {
      description: `${RIN_RULE_TAG} Trailing slash index.html rewrite`,
      expression: `(${hostCond} and not starts_with(http.request.uri.path, "/api/") and not starts_with(http.request.uri.path, "/blob/") and not starts_with(http.request.uri.path, "/admin/") and ends_with(http.request.uri.path, "/"))`,
      action: "rewrite",
      action_parameters: {
        uri: { path: { expression: 'concat(http.request.uri.path, "index.html")' } },
      },
      enabled: true,
    },
    {
      description: `${RIN_RULE_TAG} Clean URL index.html rewrite`,
      expression: `(${hostCond} and not starts_with(http.request.uri.path, "/api/") and not starts_with(http.request.uri.path, "/blob/") and not starts_with(http.request.uri.path, "/admin/") and not ends_with(http.request.uri.path, "/") and not (http.request.uri.path contains "."))`,
      action: "rewrite",
      action_parameters: {
        uri: { path: { expression: 'concat(http.request.uri.path, "/index.html")' } },
      },
      enabled: true,
    },
  ];
}

export function buildMirrorZoneCacheRule(domains: readonly string[]): MirrorZoneRulePayload {
  const hostCond = buildHostCondition(domains);
  return {
    description: `${RIN_RULE_TAG} Cache static R2 mirror HTML and assets`,
    expression: `(${hostCond} and not starts_with(http.request.uri.path, "/api/") and not starts_with(http.request.uri.path, "/blob/") and not starts_with(http.request.uri.path, "/admin/"))`,
    action: "set_cache_settings",
    action_parameters: {
      cache: true,
      edge_ttl: {
        mode: "respect_origin",
        status_code_ttl: [
          {
            status_code_range: { from: 400, to: 599 },
            value: 0,
          },
        ],
      },
    },
    enabled: true,
  };
}

async function upsertPhaseRules(params: {
  zoneId: string;
  apiToken: string;
  phase: "http_request_transform" | "http_request_cache_settings";
  rinRules: MirrorZoneRulePayload[];
  fetchImpl: typeof fetch;
}): Promise<void> {
  const baseUrl = `https://api.cloudflare.com/client/v4/zones/${encodeURIComponent(params.zoneId)}/rulesets/phases/${encodeURIComponent(params.phase)}/entrypoint`;
  const headers = {
    Authorization: `Bearer ${params.apiToken}`,
    "Content-Type": "application/json",
  };
  let existingRules: Array<Record<string, unknown>> = [];
  const getRes = await params.fetchImpl(baseUrl, { headers });
  if (getRes.ok) {
    const data = (await getRes.json()) as { result?: { rules?: Array<Record<string, unknown>> } };
    existingRules = (data.result?.rules ?? []).filter(
      (r) => typeof r.description !== "string" || !r.description.includes(RIN_RULE_TAG),
    );
  } else if (getRes.status !== 404) {
    const text = await getRes.text().catch(() => "");
    throw new Error(
      `Failed reading ${params.phase} rules (${getRes.status}): ${text.slice(0, 200)}`,
    );
  } else {
    await getRes.body?.cancel().catch(() => {});
  }
  const putRes = await params.fetchImpl(baseUrl, {
    method: "PUT",
    headers,
    body: JSON.stringify({ rules: [...existingRules, ...params.rinRules] }),
  });
  if (!putRes.ok) {
    const text = await putRes.text().catch(() => "");
    throw new Error(
      `Failed updating ${params.phase} rules (${putRes.status}): ${text.slice(0, 200)}`,
    );
  }
  await putRes.body?.cancel().catch(() => {});
}

export async function ensureMirrorZoneRules(params: {
  zoneId: string;
  apiToken: string;
  domains: readonly string[];
  fetchImpl?: typeof fetch;
}): Promise<void> {
  const fetchImpl = params.fetchImpl ?? fetch;
  await upsertPhaseRules({
    zoneId: params.zoneId,
    apiToken: params.apiToken,
    phase: "http_request_transform",
    rinRules: buildMirrorZoneTransformRules(params.domains),
    fetchImpl,
  });
  await upsertPhaseRules({
    zoneId: params.zoneId,
    apiToken: params.apiToken,
    phase: "http_request_cache_settings",
    rinRules: [buildMirrorZoneCacheRule(params.domains)],
    fetchImpl,
  });
}

const RETRYABLE_R2_STATUSES = new Set([408, 429, 500, 502, 503, 504]);

function computeRetryDelayMs(
  attempt: number,
  baseDelayMs: number,
  retryAfterHeader?: string | null,
): number {
  const retryAfterSec = retryAfterHeader ? Number(retryAfterHeader.trim()) : Number.NaN;
  if (Number.isFinite(retryAfterSec) && retryAfterSec > 0) {
    return Math.min(retryAfterSec * 1000, 10_000);
  }
  const exp = Math.min(baseDelayMs * 2 ** attempt, 10_000);
  const jitter = Math.random() * Math.max(1, Math.floor(baseDelayMs / 2));
  return exp + jitter;
}

async function putMirrorObjectRest(params: {
  file: MirrorAssetFile;
  bucketName: string;
  accountId: string;
  apiToken: string;
  fetchImpl: typeof fetch;
  maxRetries: number;
  retryBaseDelayMs: number;
}): Promise<void> {
  const encodedKey = params.file.key.split("/").map(encodeURIComponent).join("/");
  const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(params.accountId)}/r2/buckets/${encodeURIComponent(params.bucketName)}/objects/${encodedKey}`;
  const body = readFileSync(params.file.absPath);

  for (let attempt = 0; attempt <= params.maxRetries; attempt += 1) {
    let res: Response;
    try {
      res = await params.fetchImpl(url, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${params.apiToken}`,
          "Content-Type": params.file.contentType,
          "Cache-Control": params.file.cacheControl,
        },
        body,
      });
    } catch (err) {
      if (attempt >= params.maxRetries) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(`R2 REST upload failed for ${params.file.key}: ${msg}`);
      }
      await new Promise((r) =>
        setTimeout(r, computeRetryDelayMs(attempt, params.retryBaseDelayMs)),
      );
      continue;
    }

    if (res.ok) {
      await res.body?.cancel().catch(() => {});
      return;
    }

    const errText = (await res.text().catch(() => "")).trim().slice(0, 200);
    if (!RETRYABLE_R2_STATUSES.has(res.status) || attempt >= params.maxRetries) {
      const detail = errText ? `: ${errText}` : "";
      throw new Error(`R2 REST upload failed for ${params.file.key} (${res.status})${detail}`);
    }

    const delayMs = computeRetryDelayMs(
      attempt,
      params.retryBaseDelayMs,
      res.headers.get("Retry-After"),
    );
    await new Promise((r) => setTimeout(r, delayMs));
  }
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
  const files = collectMirrorAssetFiles(params.clientDistDir);
  if (files.length === 0) return 0;
  const fetchImpl = params.fetchImpl ?? fetch;
  const maxRetries = params.maxRetries ?? 5;
  const retryBaseDelayMs = params.retryBaseDelayMs ?? 400;
  const concurrency = Math.max(1, params.concurrency ?? 4);
  let idx = 0;
  const workerCount = Math.min(concurrency, files.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (idx < files.length) {
        const file = files[idx++]!;
        if (params.accountId && params.apiToken) {
          await putMirrorObjectRest({
            file,
            bucketName: params.bucketName,
            accountId: params.accountId,
            apiToken: params.apiToken,
            fetchImpl,
            maxRetries,
            retryBaseDelayMs,
          });
        } else {
          const cliRetries = maxRetries === 0 ? 0 : Math.min(maxRetries, 2);
          for (let attempt = 0; attempt <= cliRetries; attempt += 1) {
            const proc = spawnSync(
              "bun",
              [
                "x",
                "wrangler",
                "r2",
                "object",
                "put",
                `${params.bucketName}/${file.key}`,
                "--file",
                file.absPath,
                "--content-type",
                file.contentType,
                "--cache-control",
                file.cacheControl,
                "--remote",
              ],
              { cwd: params.root, encoding: "utf8" },
            );
            if (proc.status === 0) break;
            if (attempt >= cliRetries) {
              throw new Error(`wrangler r2 object put failed for ${file.key}: ${proc.stderr}`);
            }
            await new Promise((r) => setTimeout(r, computeRetryDelayMs(attempt, retryBaseDelayMs)));
          }
        }
      }
    }),
  );
  return files.length;
}

if (import.meta.main) {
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
    clientDistDir: resolve(root, "apps/web/dist/client"),
    bucketName: siteBucketName,
    accountId: process.env.CLOUDFLARE_ACCOUNT_ID?.trim(),
    apiToken: process.env.CLOUDFLARE_API_TOKEN?.trim(),
    root,
  });
  console.log(`Uploaded ${uploaded} static asset(s) to R2 mirror bucket "${siteBucketName}".`);
}
