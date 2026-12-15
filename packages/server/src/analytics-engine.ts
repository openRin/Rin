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
        input.ip.slice(0, 48),
        input.entryId !== undefined ? String(input.entryId) : "",
      ],
      doubles: [1, input.entryId ?? 0],
    });
    return true;
  } catch {
    return false;
  }
}
