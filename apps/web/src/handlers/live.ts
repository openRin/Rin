import { LiveEngineService } from "@openrin/edge-core/live";
import { sanitizeRenderedHtml } from "@openrin/markdown/edge";
import type { RinEnv } from "@openrin/server";

export function createWebLiveEngine(env: RinEnv): LiveEngineService {
  const live = new LiveEngineService({
    sanitizeHtml: (html) => sanitizeRenderedHtml(html),
  });

  live.fragment("site:stats", {
    cacheable: true,
    maxAge: 30,
    async render() {
      try {
        const row = await env.DB.prepare(
          "SELECT COUNT(*) AS count FROM entries WHERE status = 'published' AND listed = 1",
        ).first<{ count?: number }>();
        const count = Number(row?.count ?? 0);
        return `<span class="rin-live-stats" data-count="${count}">${count}</span>`;
      } catch {
        return `<span class="rin-live-stats" data-count="0">0</span>`;
      }
    },
  });

  return live;
}

export async function handleLiveRequest(request: Request, env: RinEnv): Promise<Response> {
  const live = createWebLiveEngine(env);
  const res = await live.handleRequest(request);
  return res ?? new Response("Not Found", { status: 404 });
}
