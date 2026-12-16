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
  accountId: string;
  apiToken: string;
  bucketName: string;
  fetchImpl?: typeof fetch;
}): Promise<MirrorProvisionResult> {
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
      return { ok: true, created: true };
    }
    if (res.status === 409) {
      return { ok: true, created: false };
    }
    if (res.status === 401 || res.status === 403) {
      return { ok: false, skippedReason: `HTTP ${res.status} (insufficient R2 permission)` };
    }
    return { ok: false, skippedReason: `HTTP ${res.status}` };
  } catch (err) {
    return { ok: false, skippedReason: err instanceof Error ? err.message : String(err) };
  }
}

export async function ensureR2CustomDomain(params: {
  accountId: string;
  apiToken: string;
  bucketName: string;
  domain: string;
  zoneId: string;
  fetchImpl?: typeof fetch;
}): Promise<MirrorProvisionResult> {
  const fetchImpl = params.fetchImpl ?? fetch;
  try {
    const res = await fetchImpl(
      `${CF_API_BASE}/accounts/${encodeURIComponent(params.accountId)}/r2/buckets/${encodeURIComponent(params.bucketName)}/domains/custom`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${params.apiToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          domain: params.domain,
          zoneId: params.zoneId,
          enabled: true,
        }),
      },
    );
    if (res.status === 200 || res.status === 201) {
      return { ok: true, created: true };
    }
    if (res.status === 409) {
      return { ok: true, created: false };
    }
    if (res.status === 401 || res.status === 403) {
      return { ok: false, skippedReason: `HTTP ${res.status} (insufficient R2 permission)` };
    }
    return { ok: false, skippedReason: `HTTP ${res.status}` };
  } catch (err) {
    return { ok: false, skippedReason: err instanceof Error ? err.message : String(err) };
  }
}

const BOOTSTRAP_HTML =
  '<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=/admin/setup"><title>Redirecting…</title>';

export async function ensureMirrorBootstrapIndex(params: {
  accountId: string;
  apiToken: string;
  bucketName: string;
  fetchImpl?: typeof fetch;
}): Promise<boolean> {
  const fetchImpl = params.fetchImpl ?? fetch;
  const objectUrl = `${CF_API_BASE}/accounts/${encodeURIComponent(params.accountId)}/r2/buckets/${encodeURIComponent(params.bucketName)}/objects/index.html`;
  try {
    const headRes = await fetchImpl(objectUrl, {
      method: "HEAD",
      headers: { Authorization: `Bearer ${params.apiToken}` },
    });
    if (headRes.status === 200) {
      return false;
    }
    if (headRes.status !== 404) {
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
