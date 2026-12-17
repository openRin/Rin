export interface StoredGitHubOAuthConfig {
  enabled: boolean;
  clientId: string;
  clientSecret: string;
}

const githubOAuthConfigCache = new WeakMap<
  D1Database,
  { value: StoredGitHubOAuthConfig; expiresAt: number }
>();

function isValidCacheKey(d1: unknown): d1 is D1Database {
  return Boolean(d1) && typeof d1 === "object";
}

export function getCachedGitHubOAuthConfig(
  d1?: D1Database | null,
): { value: StoredGitHubOAuthConfig; expiresAt: number } | undefined {
  if (!isValidCacheKey(d1)) return undefined;
  return githubOAuthConfigCache.get(d1);
}

export function setCachedGitHubOAuthConfig(
  d1: D1Database | null | undefined,
  entry: { value: StoredGitHubOAuthConfig; expiresAt: number },
): void {
  if (!isValidCacheKey(d1)) return;
  githubOAuthConfigCache.set(d1, entry);
}

export function invalidateOAuthConfigCache(d1?: D1Database | null): void {
  if (isValidCacheKey(d1)) {
    githubOAuthConfigCache.delete(d1);
  }
}
