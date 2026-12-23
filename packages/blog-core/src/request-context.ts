export interface EventRequestCfProperties {
  readonly country?: string;
  readonly region?: string;
  readonly regionCode?: string;
  readonly city?: string;
  readonly continent?: string;
  readonly postalCode?: string;
  readonly metroCode?: string;
  readonly timezone?: string;
  readonly latitude?: string;
  readonly longitude?: string;
  readonly asn?: number;
  readonly asOrganization?: string;
  readonly colo?: string;
}

export interface EventRequestContext {
  readonly ip: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly cf?: Readonly<EventRequestCfProperties>;
  header(name: string): string | undefined;
}

const SENSITIVE_HEADER_NAMES = new Set([
  "cookie",
  "set-cookie",
  "authorization",
  "proxy-authorization",
  "proxy-authenticate",
  "www-authenticate",
  "api-key",
  "private-token",
  "x-api-key",
  "x-auth-token",
  "x-csrf-token",
  "x-xsrf-token",
  "x-session-id",
  "x-session-token",
  "x-access-token",
  "x-id-token",
  "x-webhook-secret",
  "x-original-authorization",
  "x-forwarded-authorization",
  "x-real-authorization",
  "x-forwarded-user",
  "x-forwarded-email",
  "x-remote-user",
  "x-rin-deploy-nonce",
  "cf-access-jwt-assertion",
  "cf-access-authenticated-user-email",
]);

const SENSITIVE_HEADER_PREFIXES = [
  "cf-access-",
  "x-cf-access-",
  "x-auth-request-",
  "x-hub-signature",
  "x-rin-internal-",
  "x-rin-auth-",
  "x-rin-deploy-",
  "x-rin-secret-",
] as const;

const PRIORITY_METADATA_HEADERS = [
  "user-agent",
  "accept-language",
  "referer",
  "origin",
  "x-rin-locale",
  "cf-ipcountry",
  "sec-ch-ua",
  "sec-ch-ua-mobile",
  "sec-ch-ua-platform",
  "sec-ch-ua-full-version-list",
  "sec-ch-ua-arch",
  "sec-ch-ua-model",
  "dnt",
] as const;

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const CF_STRING_KEYS = [
  "country",
  "region",
  "regionCode",
  "city",
  "continent",
  "postalCode",
  "metroCode",
  "timezone",
  "latitude",
  "longitude",
  "asOrganization",
  "colo",
] as const;

const MAX_HEADER_COUNT = 64;
const MAX_HEADER_VALUE_LEN = 512;
const MAX_IP_LEN = 64;
const MAX_CF_STRING_LEN = 128;

function isSensitiveHeader(lowerName: string): boolean {
  if (!lowerName || FORBIDDEN_KEYS.has(lowerName)) return true;
  if (SENSITIVE_HEADER_NAMES.has(lowerName)) return true;
  return SENSITIVE_HEADER_PREFIXES.some((prefix) => lowerName.startsWith(prefix));
}

function extractClientIp(rawRequest: Request): string {
  const cfIp = rawRequest.headers.get("cf-connecting-ip")?.trim().slice(0, MAX_IP_LEN);
  if (cfIp) return cfIp;
  const xff = rawRequest.headers.get("x-forwarded-for")?.split(",")[0]?.trim().slice(0, MAX_IP_LEN);
  if (xff) return xff;
  return "anon";
}

function extractCfProperties(rawRequest: Request): Readonly<EventRequestCfProperties> | undefined {
  const rawCf = (rawRequest as unknown as { cf?: Record<string, unknown> }).cf;
  if (!rawCf || typeof rawCf !== "object") return undefined;

  const out: Record<string, string | number> = {};
  for (const key of CF_STRING_KEYS) {
    const val = rawCf[key];
    if (typeof val === "string") {
      const trimmed = val.trim().slice(0, MAX_CF_STRING_LEN);
      if (trimmed) out[key] = trimmed;
    }
  }
  const asn = rawCf.asn;
  if (typeof asn === "number" && Number.isFinite(asn) && Number.isInteger(asn)) {
    out.asn = asn;
  }

  return Object.keys(out).length > 0 ? Object.freeze(out as EventRequestCfProperties) : undefined;
}

export function buildEventRequestContext(rawRequest: Request): EventRequestContext {
  const ip = extractClientIp(rawRequest);
  const cleanHeaders: Record<string, string> = Object.create(null);
  let count = 0;

  // Capture standard metadata headers first so arbitrary dummy headers cannot crowd them out.
  for (const name of PRIORITY_METADATA_HEADERS) {
    const val = rawRequest.headers.get(name);
    if (val !== null) {
      cleanHeaders[name] = val.trim().slice(0, MAX_HEADER_VALUE_LEN);
      count += 1;
    }
  }

  rawRequest.headers.forEach((value, name) => {
    if (count >= MAX_HEADER_COUNT) return;
    const lower = name.toLowerCase();
    if (isSensitiveHeader(lower) || lower in cleanHeaders) return;
    cleanHeaders[lower] = value.trim().slice(0, MAX_HEADER_VALUE_LEN);
    count += 1;
  });

  const headers = Object.freeze(cleanHeaders);
  const cf = extractCfProperties(rawRequest);

  const ctx: EventRequestContext = {
    ip,
    headers,
    ...(cf ? { cf } : {}),
    header(name: string): string | undefined {
      const lower = name.toLowerCase();
      if (FORBIDDEN_KEYS.has(lower)) return undefined;
      return Object.hasOwn(headers, lower) ? headers[lower] : undefined;
    },
  };

  return Object.freeze(ctx);
}
