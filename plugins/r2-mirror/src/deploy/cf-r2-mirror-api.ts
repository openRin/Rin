import { spawnSync } from "node:child_process";

export { ensureMirrorBootstrapIndex, purgeZoneUrls } from "./lib-r2-zone-ops.ts";

const CF_API_BASE = "https://api.cloudflare.com/client/v4";
const CF_API_TIMEOUT_MS = 15_000;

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
        signal: AbortSignal.timeout(CF_API_TIMEOUT_MS),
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
          signal: AbortSignal.timeout(CF_API_TIMEOUT_MS),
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
          signal: AbortSignal.timeout(CF_API_TIMEOUT_MS),
        },
      );

    try {
      const existingRes = await fetchImpl(
        `${CF_API_BASE}/accounts/${accountEncoded}/r2/buckets/${bucketEncoded}/domains/custom/${domainEncoded}`,
        { method: "GET", headers, signal: AbortSignal.timeout(CF_API_TIMEOUT_MS) },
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
          { method: "GET", headers, signal: AbortSignal.timeout(CF_API_TIMEOUT_MS) },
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
              { method: "DELETE", headers, signal: AbortSignal.timeout(CF_API_TIMEOUT_MS) },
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
