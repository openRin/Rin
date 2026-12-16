import type { StoredGitHubOAuthConfig } from "./settings-store.ts";

let githubOAuthConfigCache = new WeakMap<
  D1Database,
  { value: StoredGitHubOAuthConfig; expiresAt: number }
>();
let setupInitializedCache = new WeakMap<D1Database, boolean>();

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
    return;
  }
  githubOAuthConfigCache = new WeakMap();
}

export function getCachedSetupInitialized(d1: D1Database): boolean | undefined {
  return setupInitializedCache.get(d1);
}

export function setCachedSetupInitialized(d1: D1Database, value: boolean): void {
  setupInitializedCache.set(d1, value);
}

export function invalidateSetupInitializedCache(d1?: D1Database): void {
  if (d1) {
    setupInitializedCache.delete(d1);
    return;
  }
  setupInitializedCache = new WeakMap();
}
