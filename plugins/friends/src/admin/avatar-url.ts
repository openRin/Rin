function normalizeHostedBaseUrl(raw: string): { origin: string; pathname: string } | null {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return null;
  const withProtocol = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : `https://${trimmed.replace(/^\/+/, "")}`;
  try {
    const parsed = new URL(withProtocol);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return {
      origin: parsed.origin.toLowerCase(),
      pathname: parsed.pathname.replace(/\/+$/, ""),
    };
  } catch {
    return null;
  }
}

function matchesHostedBaseUrl(parsedUrl: URL, base: { origin: string; pathname: string }): boolean {
  if (parsedUrl.origin.toLowerCase() !== base.origin) return false;
  if (!base.pathname) return true;
  return parsedUrl.pathname === base.pathname || parsedUrl.pathname.startsWith(`${base.pathname}/`);
}

export function extractHostedAvatarPrefixes(
  settings: { sections?: Record<string, Record<string, unknown>> } | null | undefined,
  selfOrigin?: string,
): string[] {
  const prefixes: string[] = [];
  const origin = (
    selfOrigin ?? (typeof window !== "undefined" ? (window.location?.origin ?? "") : "")
  )
    .trim()
    .replace(/\/+$/, "");
  if (origin) {
    prefixes.push(`${origin}/blob`);
  }
  const storage = settings?.sections?.storage;
  const candidates = [
    storage?.s3AccessHost,
    storage?.r2PublicUrl,
    settings?.sections?.media?.publicUrl,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim()) {
      prefixes.push(candidate.trim());
    }
  }
  return prefixes;
}

export function isExternalAvatarUrl(url: string, hostedPrefixes: readonly string[] = []): boolean {
  const trimmed = url.trim();
  if (!trimmed || (trimmed.startsWith("/") && !trimmed.startsWith("//"))) return false;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;

  if (typeof window !== "undefined" && window.location?.origin) {
    const selfBase = normalizeHostedBaseUrl(`${window.location.origin.replace(/\/+$/, "")}/blob`);
    if (selfBase && matchesHostedBaseUrl(parsed, selfBase)) return false;
  }

  for (const rawPrefix of hostedPrefixes) {
    const base = normalizeHostedBaseUrl(rawPrefix);
    if (base && matchesHostedBaseUrl(parsed, base)) return false;
  }

  return true;
}
