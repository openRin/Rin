export interface StoredGitHubOAuthConfig {
  enabled: boolean;
  clientId: string;
  clientSecret: string;
}

const githubOAuthConfigCache = new WeakMap<
  D1Database,
  { value: StoredGitHubOAuthConfig; expiresAt: number }
>();

export function getCachedGitHubOAuthConfig(
  d1: D1Database,
): { value: StoredGitHubOAuthConfig; expiresAt: number } | undefined {
  return githubOAuthConfigCache.get(d1);
}

export function setCachedGitHubOAuthConfig(
  d1: D1Database,
  entry: { value: StoredGitHubOAuthConfig; expiresAt: number },
): void {
  githubOAuthConfigCache.set(d1, entry);
}

export function invalidateOAuthConfigCache(d1?: D1Database): void {
  if (d1) {
    githubOAuthConfigCache.delete(d1);
  }
}
