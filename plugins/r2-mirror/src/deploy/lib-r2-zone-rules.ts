export interface MirrorZoneRulePayload {
  description: string;
  expression: string;
  action: "rewrite" | "set_cache_settings";
  action_parameters: Record<string, unknown>;
  enabled: boolean;
}

const CF_API_BASE = "https://api.cloudflare.com/client/v4";
const CF_API_TIMEOUT_MS = 15_000;
const RIN_RULE_TAG = "[rin-mirror]";

const CORE_WORKER_PREFIXES = [
  "/api/",
  "/blob/",
  "/admin/",
  "/assets/",
  "/fonts/",
  "/_rin_",
] as const;
const EXTRA_WORKER_ROUTE_RE = /^\/[a-zA-Z0-9/_-]+$/;

export function normalizeExtraWorkerRoutes(routes?: readonly string[]): string[] {
  if (!routes || routes.length === 0) return [];
  const out = new Set<string>();
  for (const raw of routes) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (!trimmed || !EXTRA_WORKER_ROUTE_RE.test(trimmed)) continue;
    if (trimmed.includes("..") || trimmed.includes("//")) continue;
    if (CORE_WORKER_PREFIXES.some((prefix) => trimmed.startsWith(prefix))) continue;
    out.add(trimmed);
  }
  return [...out];
}

function buildExcludeWorkerExpression(extraWorkerRoutes?: readonly string[]): string {
  const clauses = CORE_WORKER_PREFIXES.map(
    (prefix) => `not starts_with(http.request.uri.path, "${prefix}")`,
  );
  for (const route of normalizeExtraWorkerRoutes(extraWorkerRoutes)) {
    clauses.push(
      route.endsWith("/")
        ? `not starts_with(http.request.uri.path, "${route}")`
        : `http.request.uri.path ne "${route}"`,
    );
  }
  return clauses.join(" and ");
}

function buildHostCondition(domains: readonly string[]): string {
  const quoted = domains.map((d) => `"${d.trim()}"`).join(" ");
  return `http.host in {${quoted}}`;
}

export function buildMirrorZoneTransformRules(
  domains: readonly string[],
  extraWorkerRoutes?: readonly string[],
): MirrorZoneRulePayload[] {
  const hostCond = buildHostCondition(domains);
  const excludeExpr = buildExcludeWorkerExpression(extraWorkerRoutes);
  return [
    {
      description: `${RIN_RULE_TAG} Trailing slash index.html rewrite`,
      expression: `(${hostCond} and ${excludeExpr} and ends_with(http.request.uri.path, "/"))`,
      action: "rewrite",
      action_parameters: {
        uri: { path: { expression: 'concat(http.request.uri.path, "index.html")' } },
      },
      enabled: true,
    },
    {
      description: `${RIN_RULE_TAG} Clean URL index.html rewrite`,
      expression: `(${hostCond} and ${excludeExpr} and not ends_with(http.request.uri.path, "/") and not (http.request.uri.path contains "."))`,
      action: "rewrite",
      action_parameters: {
        uri: { path: { expression: 'concat(http.request.uri.path, "/index.html")' } },
      },
      enabled: true,
    },
  ];
}

export function buildMirrorZoneCacheRule(
  domains: readonly string[],
  extraWorkerRoutes?: readonly string[],
): MirrorZoneRulePayload {
  const hostCond = buildHostCondition(domains);
  const excludeExpr = buildExcludeWorkerExpression(extraWorkerRoutes);
  return {
    description: `${RIN_RULE_TAG} Cache static R2 mirror HTML and feeds`,
    expression: `(${hostCond} and ${excludeExpr})`,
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

function extractRuleHosts(expression: unknown): string[] {
  if (typeof expression !== "string") return [];
  const match = expression.match(/http\.host\s+in\s+\{([^}]*)\}/);
  if (!match) return [];
  return [...match[1]!.matchAll(/"([^"]+)"/g)].map((m) => m[1]!.trim().toLowerCase());
}

function ruleTargetsAnyDomain(
  rule: Record<string, unknown>,
  domainSet: ReadonlySet<string>,
): boolean {
  const hosts = extractRuleHosts(rule.expression);
  return hosts.some((h) => domainSet.has(h));
}

async function upsertPhaseRules(params: {
  zoneId: string;
  apiToken: string;
  phase: "http_request_transform" | "http_request_cache_settings";
  domains: readonly string[];
  rinRules: MirrorZoneRulePayload[];
  fetchImpl: typeof fetch;
}): Promise<void> {
  const domainSet = new Set(params.domains.map((d) => d.trim().toLowerCase()).filter(Boolean));
  const baseUrl = `${CF_API_BASE}/zones/${encodeURIComponent(params.zoneId)}/rulesets/phases/${encodeURIComponent(params.phase)}/entrypoint`;
  const headers = {
    Authorization: `Bearer ${params.apiToken}`,
    "Content-Type": "application/json",
  };
  let existingRules: Array<Record<string, unknown>> = [];
  const getRes = await params.fetchImpl(baseUrl, {
    headers,
    signal: AbortSignal.timeout(CF_API_TIMEOUT_MS),
  });
  if (getRes.ok) {
    const data = (await getRes.json()) as { result?: { rules?: Array<Record<string, unknown>> } };
    existingRules = (data.result?.rules ?? []).filter(
      (r) =>
        typeof r.description !== "string" ||
        !r.description.includes(RIN_RULE_TAG) ||
        !ruleTargetsAnyDomain(r, domainSet),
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
    signal: AbortSignal.timeout(CF_API_TIMEOUT_MS),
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
  extraWorkerRoutes?: readonly string[];
  fetchImpl?: typeof fetch;
}): Promise<void> {
  const fetchImpl = params.fetchImpl ?? fetch;
  await upsertPhaseRules({
    zoneId: params.zoneId,
    apiToken: params.apiToken,
    phase: "http_request_transform",
    domains: params.domains,
    rinRules: buildMirrorZoneTransformRules(params.domains, params.extraWorkerRoutes),
    fetchImpl,
  });
  await upsertPhaseRules({
    zoneId: params.zoneId,
    apiToken: params.apiToken,
    phase: "http_request_cache_settings",
    domains: params.domains,
    rinRules: [buildMirrorZoneCacheRule(params.domains, params.extraWorkerRoutes)],
    fetchImpl,
  });
}
