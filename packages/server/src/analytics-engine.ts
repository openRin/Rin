import { resolveAnalyticsEngine } from "./cf-bindings.ts";
import type { RinEnv } from "./env.ts";

export interface AnalyticsEngineEventInput {
  metric: "visit" | "comment";
  pagePath: string;
  region: string;
  ip: string;
  entryId?: number;
}

/**
 * Write an analytics event to Cloudflare Workers Analytics Engine when bound.
 * Returns true if written, false when unbound or failed (D1 remains the fallback/queryable store).
 */
function fnv1aHex(value: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function writeAnalyticsEnginePoint(
  env: RinEnv | undefined,
  input: AnalyticsEngineEventInput,
): boolean {
  if (!env) return false;
  const dataset = resolveAnalyticsEngine(env);
  if (!dataset) return false;

  try {
    dataset.binding.writeDataPoint({
      indexes: [input.pagePath.slice(0, 96)],
      blobs: [
        input.metric,
        input.pagePath.slice(0, 96),
        (input.region || "unknown").slice(0, 48),
        fnv1aHex(input.ip),
        input.entryId !== undefined ? String(input.entryId) : "",
      ],
      doubles: [1, input.entryId ?? 0],
    });
    return true;
  } catch {
    return false;
  }
}
