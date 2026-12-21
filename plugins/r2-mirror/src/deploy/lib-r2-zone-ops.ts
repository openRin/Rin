import type { spawnSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CF_API_BASE = "https://api.cloudflare.com/client/v4";
const CF_API_TIMEOUT_MS = 15_000;
type SpawnSyncFn = typeof spawnSync;

const BOOTSTRAP_HTML =
  '<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=/admin/setup"><title>Redirecting…</title>';

export async function ensureMirrorBootstrapIndex(params: {
  accountId?: string;
  apiToken?: string;
  bucketName: string;
  root?: string;
  fetchImpl?: typeof fetch;
  spawnImpl?: SpawnSyncFn;
}): Promise<boolean> {
  if (params.accountId && params.apiToken) {
    const fetchImpl = params.fetchImpl ?? fetch;
    const objectUrl = `${CF_API_BASE}/accounts/${encodeURIComponent(params.accountId)}/r2/buckets/${encodeURIComponent(params.bucketName)}/objects/index.html`;
    try {
      const getRes = await fetchImpl(objectUrl, {
        method: "GET",
        headers: { Authorization: `Bearer ${params.apiToken}` },
        signal: AbortSignal.timeout(CF_API_TIMEOUT_MS),
      });
      void getRes.body?.cancel().catch(() => {});
      if (getRes.status !== 404) return false;
      const putRes = await fetchImpl(objectUrl, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${params.apiToken}`,
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
        },
        body: BOOTSTRAP_HTML,
        signal: AbortSignal.timeout(CF_API_TIMEOUT_MS),
      });
      return putRes.ok;
    } catch {
      return false;
    }
  }

  const { spawnSync: defaultSpawnSync } = await import("node:child_process");
  const spawnImpl = params.spawnImpl ?? defaultSpawnSync;
  const runWrangler = (args: string[]) =>
    spawnImpl("bun", ["x", "wrangler", ...args], {
      cwd: params.root ?? process.cwd(),
      env: process.env,
      encoding: "utf8",
    });

  const getProc = runWrangler([
    "r2",
    "object",
    "get",
    `${params.bucketName}/index.html`,
    "--remote",
    "--pipe",
  ]);
  if (getProc.status === 0) return false;

  const tmpPath = join(
    tmpdir(),
    `rin-bootstrap-${Date.now()}-${Math.random().toString(36).slice(2)}.html`,
  );
  try {
    writeFileSync(tmpPath, BOOTSTRAP_HTML, "utf8");
    const putProc = runWrangler([
      "r2",
      "object",
      "put",
      `${params.bucketName}/index.html`,
      "--file",
      tmpPath,
      "--content-type",
      "text/html; charset=utf-8",
      "--cache-control",
      "no-store",
      "--remote",
    ]);
    return putProc.status === 0;
  } catch {
    return false;
  } finally {
    rmSync(tmpPath, { force: true });
  }
}

export async function purgeZoneUrls(params: {
  zoneId: string;
  apiToken: string;
  urls: readonly string[];
  fetchImpl?: typeof fetch;
}): Promise<boolean> {
  if (params.urls.length === 0) return true;
  const fetchImpl = params.fetchImpl ?? fetch;
  try {
    let allOk = true;
    for (let i = 0; i < params.urls.length; i += 30) {
      const chunk = params.urls.slice(i, i + 30);
      const res = await fetchImpl(
        `${CF_API_BASE}/zones/${encodeURIComponent(params.zoneId)}/purge_cache`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${params.apiToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ files: chunk }),
          signal: AbortSignal.timeout(CF_API_TIMEOUT_MS),
        },
      );
      await res.body?.cancel().catch(() => {});
      if (!res.ok) allOk = false;
    }
    return allOk;
  } catch {
    return false;
  }
}
