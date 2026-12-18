import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

export interface MirrorAssetFileForUpload {
  key: string;
  absPath: string;
  contentType: string;
  cacheControl: string;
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
  file: MirrorAssetFileForUpload;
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

export async function uploadCollectedMirrorAssets(
  files: readonly MirrorAssetFileForUpload[],
  params: {
    bucketName: string;
    accountId?: string;
    apiToken?: string;
    root: string;
    fetchImpl?: typeof fetch;
    concurrency?: number;
    maxRetries?: number;
    retryBaseDelayMs?: number;
  },
): Promise<number> {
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
