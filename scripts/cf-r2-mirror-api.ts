import { spawnSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CF_API_BASE = "https://api.cloudflare.com/client/v4";

export interface ResolvedZone {
  zoneId: string;
  zoneName: string;
}

export interface MirrorProvisionResult {
  ok: boolean;
  created?: boolean;
  skippedReason?: string;
}

export type SpawnSyncFn = typeof spawnSync;

function runWrangler(args: string[], root?: string, spawnImpl: SpawnSyncFn = spawnSync) {
  return spawnImpl("bun", ["x", "wrangler", ...args], {
    cwd: root ?? process.cwd(),
    env: process.env,
    encoding: "utf8",
  });
}

export async function resolveZoneForDomain(params: {
  domain: string;
  apiToken: string;
  fetchImpl?: typeof fetch;
}): Promise<ResolvedZone | null> {
  const fetchImpl = params.fetchImpl ?? fetch;
  const labels = params.domain.trim().toLowerCase().split(".").filter(Boolean);
  for (let i = 0; i <= labels.length - 2; i += 1) {
    const candidate = labels.slice(i).join(".");
    try {
      const res = await fetchImpl(`${CF_API_BASE}/zones?name=${encodeURIComponent(candidate)}`, {
        headers: {
          Authorization: `Bearer ${params.apiToken}`,
          "Content-Type": "application/json",
        },
      });
      if (!res.ok) continue;
      const data = (await res.json()) as { result?: Array<{ id?: string; name?: string }> };
      const first = data.result?.[0];
      if (first?.id && first.name) {
        return { zoneId: first.id, zoneName: first.name };
      }
    } catch {
      return null;
    }
  }
  return null;
}

export async function ensureR2Bucket(params: {
  accountId?: string;
  apiToken?: string;
  bucketName: string;
  root?: string;
  fetchImpl?: typeof fetch;
  spawnImpl?: SpawnSyncFn;
}): Promise<MirrorProvisionResult> {
  if (params.accountId && params.apiToken) {
    const fetchImpl = params.fetchImpl ?? fetch;
    try {
      const res = await fetchImpl(
        `${CF_API_BASE}/accounts/${encodeURIComponent(params.accountId)}/r2/buckets`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${params.apiToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ name: params.bucketName }),
        },
      );
      if (res.status === 200 || res.status === 201) {
        await res.body?.cancel().catch(() => {});
        return { ok: true, created: true };
      }
      if (res.status === 409) {
        await res.body?.cancel().catch(() => {});
        return { ok: true, created: false };
      }
      await res.body?.cancel().catch(() => {});
      if (res.status === 401 || res.status === 403) {
        return { ok: false, skippedReason: `HTTP ${res.status} (insufficient R2 permission)` };
      }
      return { ok: false, skippedReason: `HTTP ${res.status}` };
    } catch (err) {
      return { ok: false, skippedReason: err instanceof Error ? err.message : String(err) };
    }
  }

  const proc = runWrangler(
    ["r2", "bucket", "create", params.bucketName],
    params.root,
    params.spawnImpl,
  );
  if (proc.status === 0) {
    return { ok: true, created: true };
  }
  const combined = `${proc.stdout ?? ""}${proc.stderr ?? ""}`;
  if (/already exists/i.test(combined)) {
    return { ok: true, created: false };
  }
  return {
    ok: false,
    skippedReason: combined.trim().slice(0, 200) || `wrangler exit ${proc.status ?? 1}`,
  };
}

export async function ensureR2CustomDomain(params: {
  accountId?: string;
  apiToken?: string;
  bucketName: string;
  domain: string;
  zoneId?: string;
  workerName?: string;
  root?: string;
  fetchImpl?: typeof fetch;
  spawnImpl?: SpawnSyncFn;
}): Promise<MirrorProvisionResult> {
  if (!params.zoneId) {
    return { ok: false, skippedReason: "missing CLOUDFLARE_ZONE_ID or CLOUDFLARE_API_TOKEN" };
  }

  if (params.accountId && params.apiToken) {
    const fetchImpl = params.fetchImpl ?? fetch;
    const accountEncoded = encodeURIComponent(params.accountId);
    const bucketEncoded = encodeURIComponent(params.bucketName);
    const domainEncoded = encodeURIComponent(params.domain);
    const headers = {
      Authorization: `Bearer ${params.apiToken}`,
      "Content-Type": "application/json",
    };

    const tryAttach = () =>
      fetchImpl(
        `${CF_API_BASE}/accounts/${accountEncoded}/r2/buckets/${bucketEncoded}/domains/custom`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            domain: params.domain,
            zoneId: params.zoneId,
            enabled: true,
          }),
        },
      );

    try {
      const existingRes = await fetchImpl(
        `${CF_API_BASE}/accounts/${accountEncoded}/r2/buckets/${bucketEncoded}/domains/custom/${domainEncoded}`,
        { method: "GET", headers },
      );
      if (existingRes.status === 200) {
        await existingRes.body?.cancel().catch(() => {});
        return { ok: true, created: false };
      }
      await existingRes.body?.cancel().catch(() => {});

      let res = await tryAttach();
      if (res.status === 200 || res.status === 201) {
        await res.body?.cancel().catch(() => {});
        return { ok: true, created: true };
      }

      if (res.status === 409) {
        await res.body?.cancel().catch(() => {});
        const recordsRes = await fetchImpl(
          `${CF_API_BASE}/accounts/${accountEncoded}/workers/domains/records?hostname=${domainEncoded}`,
          { method: "GET", headers },
        );
        if (recordsRes.ok) {
          const data = (await recordsRes.json()) as {
            result?: Array<{ id?: string; hostname?: string; service?: string }>;
          };
          const match = (data.result ?? []).find(
            (r) =>
              r.id &&
              r.hostname?.toLowerCase() === params.domain.toLowerCase() &&
              (!params.workerName || r.service === params.workerName),
          );
          if (match?.id) {
            const delRes = await fetchImpl(
              `${CF_API_BASE}/accounts/${accountEncoded}/workers/domains/records/${encodeURIComponent(match.id)}`,
              { method: "DELETE", headers },
            );
            await delRes.body?.cancel().catch(() => {});
            if (delRes.ok) {
              res = await tryAttach();
              if (res.status === 200 || res.status === 201) {
                await res.body?.cancel().catch(() => {});
                return { ok: true, created: true };
              }
            }
          }
        } else {
          await recordsRes.body?.cancel().catch(() => {});
        }
        await res.body?.cancel().catch(() => {});
        return {
          ok: false,
          skippedReason:
            "HTTP 409 (domain is already bound to another Worker or DNS record; remove the conflicting domain/DNS record in Cloudflare Dashboard first)",
        };
      }

      await res.body?.cancel().catch(() => {});

      if (res.status === 401 || res.status === 403) {
        return { ok: false, skippedReason: `HTTP ${res.status} (insufficient R2 permission)` };
      }
      return { ok: false, skippedReason: `HTTP ${res.status}` };
    } catch (err) {
      return { ok: false, skippedReason: err instanceof Error ? err.message : String(err) };
    }
  }

  const proc = runWrangler(
    [
      "r2",
      "bucket",
      "domain",
      "add",
      params.bucketName,
      "--domain",
      params.domain,
      "--zone-id",
      params.zoneId,
      "-y",
    ],
    params.root,
    params.spawnImpl,
  );
  if (proc.status === 0) {
    return { ok: true, created: true };
  }
  const combined = `${proc.stdout ?? ""}${proc.stderr ?? ""}`;
  if (/already/i.test(combined)) {
    return { ok: true, created: false };
  }
  return {
    ok: false,
    skippedReason: combined.trim().slice(0, 200) || `wrangler exit ${proc.status ?? 1}`,
  };
}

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
      });
      void getRes.body?.cancel().catch(() => {});
      if (getRes.status === 200) {
        return false;
      }
      if (getRes.status !== 404) {
        return false;
      }
      const putRes = await fetchImpl(objectUrl, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${params.apiToken}`,
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
        },
        body: BOOTSTRAP_HTML,
      });
      return putRes.ok;
    } catch {
      return false;
    }
  }

  const getProc = runWrangler(
    ["r2", "object", "get", `${params.bucketName}/index.html`, "--remote", "--pipe"],
    params.root,
    params.spawnImpl,
  );
  if (getProc.status === 0) {
    return false;
  }

  const tmpPath = join(
    tmpdir(),
    `rin-bootstrap-${Date.now()}-${Math.random().toString(36).slice(2)}.html`,
  );
  try {
    writeFileSync(tmpPath, BOOTSTRAP_HTML, "utf8");
    const putProc = runWrangler(
      [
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
      ],
      params.root,
      params.spawnImpl,
    );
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
        },
      );
      await res.body?.cancel().catch(() => {});
      if (!res.ok) {
        allOk = false;
      }
    }
    return allOk;
  } catch {
    return false;
  }
}
