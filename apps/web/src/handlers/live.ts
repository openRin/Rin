import { fetchSiteContextFast } from "@openrin/blog-core/fast-reader";
import type { RinD1Database } from "@openrin/contracts/lite";
import { LiveEngineService } from "@openrin/edge-core/live";
import { sanitizeRenderedHtml } from "@openrin/markdown/edge";
import type { RinEnv } from "@openrin/server";
import { resolveEffectiveSite } from "../lib/render-context.ts";
import { getSsrPluginHost } from "../lib/ssr-kernel.ts";

export async function createWebLiveEngine(env: RinEnv): Promise<LiveEngineService> {
  const live = new LiveEngineService({
    sanitizeHtml: (html) => sanitizeRenderedHtml(html),
  });

  const ssrHost = getSsrPluginHost();
  if (env?.DB && typeof env.DB.batch === "function") {
    const baseSite = await fetchSiteContextFast(env.DB);
    await resolveEffectiveSite(baseSite, env, ssrHost);
  } else {
    await ssrHost.reconcile({});
  }

  for (const [name, def] of ssrHost.getLiveFragments()) {
    live.fragment(name, {
      cacheable: def.cacheable,
      maxAge: def.maxAge,
      trustedHtml: def.trustedHtml,
      validate: def.validate,
      render: (ctx) =>
        def.render({
          ...ctx,
          db: env?.DB as unknown as RinD1Database | undefined,
          env: env as unknown as Record<string, unknown>,
        }),
    });
  }

  return live;
}

export async function handleLiveRequest(request: Request, env: RinEnv): Promise<Response> {
  const live = await createWebLiveEngine(env);
  const res = await live.handleRequest(request);
  return res ?? new Response("Not Found", { status: 404 });
}
