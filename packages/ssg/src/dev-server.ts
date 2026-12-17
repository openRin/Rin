import { existsSync, readFileSync, statSync, watch } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { extname, join, resolve } from "node:path";
import { buildStaticSite } from "./builder.ts";
import { normalizeBase } from "./paths.ts";
import type { DevServer, StaticSiteConfig } from "./types.ts";

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".xml": "application/xml; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};

const LIVE_RELOAD_SNIPPET = `<script>new EventSource('/__rin_ssg_events').addEventListener('reload',()=>location.reload());</script>`;

function resolveFileInOutDir(outDir: string, reqPath: string, base: string): string | null {
  let pathPart: string;
  try {
    pathPart = decodeURIComponent(reqPath.split("?")[0] || "/");
  } catch {
    return null;
  }
  if (base !== "/" && pathPart.startsWith(base)) {
    pathPart = `/${pathPart.slice(base.length)}`;
  } else if (base !== "/" && `${pathPart}/` === base) {
    pathPart = "/";
  }

  const safeRel = pathPart.replace(/^\/+/, "").replace(/\.\./g, "");
  const rootPrefix = outDir.endsWith("/") ? outDir : `${outDir}/`;
  const candidates = [
    join(outDir, safeRel),
    join(outDir, safeRel, "index.html"),
    join(outDir, `${safeRel}.html`),
  ];

  for (const candidate of candidates) {
    const resolved = resolve(candidate);
    if (resolved !== outDir && !resolved.startsWith(rootPrefix)) {
      continue;
    }
    if (existsSync(resolved) && statSync(resolved).isFile()) {
      return resolved;
    }
  }
  return null;
}

export async function previewStaticSite(
  outDir: string,
  opts: {
    port?: number;
    base?: string;
    sseClients?: Set<ServerResponse>;
    injectReload?: boolean;
  } = {},
): Promise<DevServer> {
  const absOutDir = resolve(outDir);
  const port = opts.port ?? 4173;
  const base = normalizeBase(opts.base);

  const server = createServer((req, res) => {
    const urlPath = req.url ?? "/";
    if (opts.sseClients && urlPath === "/__rin_ssg_events") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      });
      res.write("retry: 500\n\n");
      opts.sseClients.add(res);
      req.on("close", () => opts.sseClients?.delete(res));
      return;
    }

    if (base !== "/" && (urlPath === "/" || urlPath === base.slice(0, -1))) {
      res.writeHead(302, { Location: base });
      res.end();
      return;
    }

    const file = resolveFileInOutDir(absOutDir, urlPath, base);
    if (!file) {
      const notFound = join(absOutDir, "404.html");
      res.writeHead(404, { "Content-Type": "text/html; charset=utf-8" });
      res.end(existsSync(notFound) ? readFileSync(notFound) : "404 Not Found");
      return;
    }

    const ext = extname(file).toLowerCase();
    res.writeHead(200, { "Content-Type": MIME_TYPES[ext] ?? "application/octet-stream" });
    if (opts.injectReload && ext === ".html") {
      const html = readFileSync(file, "utf8");
      res.end(html.replace("</body>", `${LIVE_RELOAD_SNIPPET}</body>`));
      return;
    }
    res.end(readFileSync(file));
  });

  await new Promise<void>((resolveListen) => server.listen(port, "127.0.0.1", resolveListen));
  const url = `http://127.0.0.1:${port}${base}`;
  return {
    url,
    port,
    close: () => new Promise<void>((resolveClose) => server.close(() => resolveClose())),
  };
}

export async function devStaticSite(
  configOrFactory: StaticSiteConfig | (() => Promise<StaticSiteConfig> | StaticSiteConfig),
  opts: { port?: number; watchDirs?: string[] } = {},
): Promise<DevServer> {
  const resolveConfig = () =>
    typeof configOrFactory === "function" ? configOrFactory() : configOrFactory;

  const initial = await resolveConfig();
  await buildStaticSite(initial, { isDev: true });

  const sseClients = new Set<ServerResponse>();
  const server = await previewStaticSite(initial.outDir, {
    port: opts.port ?? 4173,
    base: initial.base,
    sseClients,
    injectReload: true,
  });

  let rebuildRunning = false;
  let rebuildPending = false;
  const runRebuild = async () => {
    if (rebuildRunning) {
      rebuildPending = true;
      return;
    }
    rebuildRunning = true;
    try {
      do {
        rebuildPending = false;
        const cfg = await resolveConfig();
        await buildStaticSite(cfg, { isDev: true });
        for (const client of sseClients) {
          client.write("event: reload\ndata: 1\n\n");
        }
      } while (rebuildPending);
    } catch (err) {
      console.error("[rin-ssg] rebuild failed:", err);
    } finally {
      rebuildRunning = false;
    }
  };

  const watchers = (opts.watchDirs ?? [])
    .filter((d) => existsSync(d))
    .map((dir) => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      return watch(dir, { recursive: true }, () => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          void runRebuild();
        }, 120);
      });
    });

  return {
    url: server.url,
    port: server.port,
    close: async () => {
      for (const w of watchers) w.close();
      await server.close();
    },
  };
}
