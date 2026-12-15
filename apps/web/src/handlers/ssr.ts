import { cf, finalize } from "@astrojs/cloudflare/fetch";
import type { RinEnv } from "@rin/server";
import { astro, FetchState } from "astro/fetch";

export async function handleSsrRequest(
  request: Request,
  env: RinEnv,
  ctx?: ExecutionContext,
): Promise<Response> {
  const safeCtx =
    ctx ??
    ({
      waitUntil: () => {},
      passThroughOnException: () => {},
    } as unknown as ExecutionContext);

  const state = new FetchState(request);
  const asset = await cf(state, env as unknown as Cloudflare.Env, safeCtx);
  if (asset) {
    return asset;
  }
  return finalize(state, await astro(state));
}
