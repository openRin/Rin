export interface MirrorZoneRulePayload {
  description: string;
  expression: string;
  action: "rewrite" | "set_cache_settings";
  action_parameters: Record<string, unknown>;
  enabled: boolean;
}

const RIN_RULE_TAG = "[rin-mirror]";

const EXCLUDE_WORKER_PREFIXES = [
  'not starts_with(http.request.uri.path, "/api/")',
  'not starts_with(http.request.uri.path, "/blob/")',
  'not starts_with(http.request.uri.path, "/admin/")',
  'not starts_with(http.request.uri.path, "/assets/")',
  'not starts_with(http.request.uri.path, "/fonts/")',
].join(" and ");

function buildHostCondition(domains: readonly string[]): string {
  const quoted = domains.map((d) => `"${d.trim()}"`).join(" ");
  return `http.host in {${quoted}}`;
}

export function buildMirrorZoneTransformRules(domains: readonly string[]): MirrorZoneRulePayload[] {
  const hostCond = buildHostCondition(domains);
  return [
    {
      description: `${RIN_RULE_TAG} Trailing slash index.html rewrite`,
      expression: `(${hostCond} and ${EXCLUDE_WORKER_PREFIXES} and ends_with(http.request.uri.path, "/"))`,
      action: "rewrite",
      action_parameters: {
        uri: { path: { expression: 'concat(http.request.uri.path, "index.html")' } },
      },
      enabled: true,
    },
    {
      description: `${RIN_RULE_TAG} Clean URL index.html rewrite`,
      expression: `(${hostCond} and ${EXCLUDE_WORKER_PREFIXES} and not ends_with(http.request.uri.path, "/") and not (http.request.uri.path contains "."))`,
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
    description: `${RIN_RULE_TAG} Cache static R2 mirror HTML and feeds`,
    expression: `(${hostCond} and ${EXCLUDE_WORKER_PREFIXES})`,
    action: "set_cache_settings",
    action_parameters: {
      cache: true,
      edge_ttl: {
        mode: "respect_origin",
        status_code_ttl: [{ status_code_range: { from: 400, to: 599 }, value: 0 }],
      },
      browser_ttl: {
        mode: "respect_origin",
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
