import { createHash, randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { relative, resolve } from "node:path";
import {
  ASSETS_HASH_KEY,
  DEPLOY_ASSETS_HASH_HEADER,
  DEPLOY_FINGERPRINT_HEADER,
  DEPLOY_NONCE_HEADER,
  DEPLOY_NONCE_KEY,
  MANIFEST_KEY,
  MIRROR_DIRTY_KEY,
} from "../mirror/types.ts";
import { readClientManifestAssetHash } from "./client-manifest-hash.ts";

export { readClientManifestAssetHash };

const CF_API_BASE = "https://api.cloudflare.com/client/v4";
const CLIENT_ASSET_DIRS = ["assets", "fonts"] as const;
const DEPLOY_NONCE_TTL_MS = 5 * 60_000;
const RETRYABLE_REFRESH_STATUSES = new Set([404, 502, 503, 504]);
const DEFAULT_RETRY_DELAYS_MS = [3000, 5000, 8000, 12000] as const;
const R2_REST_TIMEOUT_MS = 15_000;
const DEPLOY_REFRESH_TIMEOUT_MS = 30_000;

export interface TriggerDeployRefreshParams {
  clientDistDir: string;
  bucketName: string;
  primaryDomain: string;
  accountId?: string;
  apiToken?: string;
  fetchImpl?: typeof fetch;
  retryDelaysMs?: readonly number[];
}

export interface TriggerDeployRefreshResult {
  action:
    | "skipped-no-credentials"
    | "skipped-uninitialized"
    | "skipped-unchanged"
    | "refreshed"
    | "fallback-dirty";
  nextHash: string;
  prevHash?: string | null;
  error?: string;
}

export function computeClientAssetsFingerprint(clientDistDir: string): string {
  const files: Array<{ relPath: string; absPath: string }> = [];

  function walk(dir: string): void {
    for (const entry of readdirSync(dir)) {
      const absPath = resolve(dir, entry);
      const st = statSync(absPath);
      if (st.isDirectory()) {
        walk(absPath);
        continue;
      }
      if (!st.isFile()) continue;
      const relPath = relative(clientDistDir, absPath).replace(/\\/g, "/");
      files.push({ relPath, absPath });
    }
  }

  for (const subDir of CLIENT_ASSET_DIRS) {
    const absSubDir = resolve(clientDistDir, subDir);
    if (existsSync(absSubDir) && statSync(absSubDir).isDirectory()) {
      walk(absSubDir);
    }
  }

  files.sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0));

  const hash = createHash("sha256");
  for (const file of files) {
    const content = readFileSync(file.absPath);
    hash.update(file.relPath);
    hash.update("\0");
    hash.update(String(content.byteLength));
    hash.update("\0");
    hash.update(content);
    hash.update("\0");
  }
  return hash.digest("hex");
}

function buildR2ObjectUrl(accountId: string, bucketName: string, key: string): string {
  const encodedKey = key.split("/").map(encodeURIComponent).join("/");
  return `${CF_API_BASE}/accounts/${encodeURIComponent(accountId)}/r2/buckets/${encodeURIComponent(bucketName)}/objects/${encodedKey}`;
}

async function readR2ObjectJson<T>(params: {
  accountId: string;
  apiToken: string;
  bucketName: string;
  key: string;
  fetchImpl: typeof fetch;
}): Promise<{ exists: boolean; data: T | null }> {
  const res = await params.fetchImpl(
    buildR2ObjectUrl(params.accountId, params.bucketName, params.key),
    {
      method: "GET",
      headers: { Authorization: `Bearer ${params.apiToken}` },
      signal: AbortSignal.timeout(R2_REST_TIMEOUT_MS),
    },
  );
  if (res.status === 404) {
    await res.body?.cancel().catch(() => {});
    return { exists: false, data: null };
  }
  if (!res.ok) {
    const errText = (await res.text().catch(() => "")).trim().slice(0, 200);
    throw new Error(
      `R2 REST read failed for ${params.key} (${res.status})${errText ? `: ${errText}` : ""}`,
    );
  }
  try {
    return { exists: true, data: (await res.json()) as T };
  } catch {
    return { exists: true, data: null };
  }
}

async function putR2ObjectJson(params: {
  accountId: string;
  apiToken: string;
  bucketName: string;
  key: string;
  data: unknown;
  fetchImpl: typeof fetch;
}): Promise<void> {
  const res = await params.fetchImpl(
    buildR2ObjectUrl(params.accountId, params.bucketName, params.key),
    {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${params.apiToken}`,
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      },
      body: JSON.stringify(params.data),
      signal: AbortSignal.timeout(R2_REST_TIMEOUT_MS),
    },
  );
  if (!res.ok) {
    const errText = (await res.text().catch(() => "")).trim().slice(0, 200);
    throw new Error(
      `R2 REST write failed for ${params.key} (${res.status})${errText ? `: ${errText}` : ""}`,
    );
  }
  await res.body?.cancel().catch(() => {});
}

async function deleteR2ObjectBestEffort(params: {
  accountId: string;
  apiToken: string;
  bucketName: string;
  key: string;
  fetchImpl: typeof fetch;
}): Promise<void> {
  try {
    const res = await params.fetchImpl(
      buildR2ObjectUrl(params.accountId, params.bucketName, params.key),
      {
        method: "DELETE",
        headers: { Authorization: `Bearer ${params.apiToken}` },
        signal: AbortSignal.timeout(R2_REST_TIMEOUT_MS),
      },
    );
    await res.body?.cancel().catch(() => {});
  } catch {
    // Best-effort cleanup
  }
}

export async function triggerDeployMirrorRefreshIfNeeded(
  params: TriggerDeployRefreshParams,
): Promise<TriggerDeployRefreshResult> {
  const [nextHash, manifestHash] = await Promise.all([
    Promise.resolve(computeClientAssetsFingerprint(params.clientDistDir)),
    readClientManifestAssetHash(params.clientDistDir),
  ]);
  if (!params.accountId || !params.apiToken) {
    return { action: "skipped-no-credentials", nextHash };
  }
  const fetchImpl = params.fetchImpl ?? fetch;
  const r2Base = {
    accountId: params.accountId,
    apiToken: params.apiToken,
    bucketName: params.bucketName,
    fetchImpl,
  };

  const [manifestRes, hashRes] = await Promise.all([
    readR2ObjectJson<{ keys?: unknown; assetsHash?: unknown }>({ ...r2Base, key: MANIFEST_KEY }),
    readR2ObjectJson<{ hash?: unknown; manifestHash?: unknown }>({
      ...r2Base,
      key: ASSETS_HASH_KEY,
    }),
  ]);

  const hasCachedPages =
    manifestRes.exists && Array.isArray(manifestRes.data?.keys) && manifestRes.data.keys.length > 0;
  const prevHash = typeof hashRes.data?.hash === "string" ? hashRes.data.hash : null;
  const prevManifestHash =
    typeof hashRes.data?.manifestHash === "string" ? hashRes.data.manifestHash : null;
  const manifestAssetsHash =
    typeof manifestRes.data?.assetsHash === "string" ? manifestRes.data.assetsHash : null;

  const manifestAligned =
    !manifestHash ||
    ((!manifestAssetsHash || manifestAssetsHash === manifestHash) &&
      (!prevManifestHash || prevManifestHash === manifestHash));
  if (hasCachedPages && prevHash === nextHash && manifestAligned) {
    return { action: "skipped-unchanged", nextHash, prevHash };
  }

  const nonce = randomBytes(32).toString("hex");
  await putR2ObjectJson({
    ...r2Base,
    key: DEPLOY_NONCE_KEY,
    data: { nonce, expiresAt: Date.now() + DEPLOY_NONCE_TTL_MS },
  });

  const retryDelaysMs = params.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
  let errorMessage = "";
  for (let attempt = 0; attempt <= retryDelaysMs.length; attempt += 1) {
    try {
      const res = await fetchImpl(`https://${params.primaryDomain}/api/v1/mirror/deploy-refresh`, {
        method: "POST",
        headers: {
          [DEPLOY_NONCE_HEADER]: nonce,
          [DEPLOY_FINGERPRINT_HEADER]: nextHash,
          ...(manifestHash ? { [DEPLOY_ASSETS_HASH_HEADER]: manifestHash } : {}),
          ...(!hasCachedPages ? { "X-Rin-Mirror-Bootstrap": "1" } : {}),
        },
        signal: AbortSignal.timeout(DEPLOY_REFRESH_TIMEOUT_MS),
      });
      if (res.ok) {
        const body = (await res.json().catch(() => null)) as {
          queued?: boolean;
          skipped?: string;
        } | null;
        // Only commit ASSETS_HASH_KEY from CI when uninitialized (nothing queued);
        // full sync commits it in finalizeSmallMirrorPlan once every chunk succeeds.
        if (!hasCachedPages && body?.queued === false) {
          await putR2ObjectJson({
            ...r2Base,
            key: ASSETS_HASH_KEY,
            data: {
              hash: nextHash,
              ...(manifestHash ? { manifestHash } : {}),
              updatedAt: new Date().toISOString(),
            },
          });
          return { action: "skipped-uninitialized", nextHash, prevHash };
        }
        return { action: "refreshed", nextHash, prevHash };
      }
      const detail = (await res.text().catch(() => "")).trim().slice(0, 200);
      errorMessage = `HTTP ${res.status}${detail ? `: ${detail}` : ""}`;
      if (!RETRYABLE_REFRESH_STATUSES.has(res.status) || attempt >= retryDelaysMs.length) {
        break;
      }
    } catch (err) {
      errorMessage = err instanceof Error ? err.message : String(err);
      if (attempt >= retryDelaysMs.length) {
        break;
      }
    }
    const delayMs = retryDelaysMs[attempt] ?? 0;
    if (delayMs > 0) {
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }

  await deleteR2ObjectBestEffort({ ...r2Base, key: DEPLOY_NONCE_KEY });
  await putR2ObjectJson({
    ...r2Base,
    key: MIRROR_DIRTY_KEY,
    data: {
      dirty: true,
      updatedAt: new Date().toISOString(),
      reason: "deploy:client-assets-changed",
    },
  }).catch(() => {});

  return { action: "fallback-dirty", nextHash, prevHash, error: errorMessage };
}
