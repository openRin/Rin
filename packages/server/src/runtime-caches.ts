import { getIsolateCache, invalidateIsolateCache } from "./isolate-cache.ts";
import type { StoredGitHubOAuthConfig } from "./settings-store.ts";

export function getCachedGitHubOAuthConfig(
  d1: D1Database,
): { value: StoredGitHubOAuthConfig; expiresAt: number } | undefined {
  return getIsolateCache(d1).oauthConfig;
}

export function setCachedGitHubOAuthConfig(
  d1: D1Database,
  entry: { value: StoredGitHubOAuthConfig; expiresAt: number },
): void {
  getIsolateCache(d1).oauthConfig = entry;
}

export function invalidateOAuthConfigCache(d1?: D1Database): void {
  if (d1) {
    delete getIsolateCache(d1).oauthConfig;
    return;
  }
  invalidateIsolateCache();
}

export function getCachedSetupInitialized(d1: D1Database): boolean | undefined {
  return getIsolateCache(d1).setupInitialized;
}

export function setCachedSetupInitialized(d1: D1Database, value: boolean): void {
  getIsolateCache(d1).setupInitialized = value;
}

export function invalidateSetupInitializedCache(d1?: D1Database): void {
  if (d1) {
    delete getIsolateCache(d1).setupInitialized;
    return;
  }
  invalidateIsolateCache();
}
