import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, normalize, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { handleAdminApiMock } from "./admin-mock.ts";
import {
  type ClientManifestAssets,
  loadClientManifestAssets,
  renderHomeSsrHtml,
  renderMegaArticleHtml,
} from "./html.ts";
import { resolveSyntheticImageSpec, writeSyntheticImageResponse } from "./images.ts";

export interface StressServerHandle {
  url: string;
  port: number;
  assets: ClientManifestAssets;
  stop(): void;
}

const MIME_MAP: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".ico": "image/x-icon",
};

const COMPRESSIBLE_EXTS = new Set([".html", ".js", ".mjs", ".css", ".json", ".svg"]);
const MAX_CACHE_ENTRIES = 256;

interface CachedAsset {
  raw: Uint8Array;
  gzip?: Uint8Array;
  contentType: string;
}

function safeJoin(root: string, relPath: string): string | null {
  const cleaned = normalize(relPath).replace(/^(\.\.(\/|\\|$))+/, "");
  const full = resolve(root, `.${cleaned.startsWith("/") ? cleaned : `/${cleaned}`}`);
  if (!full.startsWith(resolve(root))) return null;
  return full;
}

function writeCompressed(
  req: IncomingMessage,
  res: ServerResponse,
  cached: CachedAsset,
  cacheControl: string,
): void {
  const acceptsGzip = String(req.headers["accept-encoding"] ?? "").includes("gzip");
  if (acceptsGzip && cached.gzip) {
    res.writeHead(200, {
      "Content-Type": cached.contentType,
      "Content-Encoding": "gzip",
      Vary: "Accept-Encoding",
      "Content-Length": String(cached.gzip.byteLength),
      "Cache-Control": cacheControl,
    });
    res.end(req.method === "HEAD" ? undefined : cached.gzip);
    return;
  }
  res.writeHead(200, {
    "Content-Type": cached.contentType,
    "Content-Length": String(cached.raw.byteLength),
    "Cache-Control": cacheControl,
  });
  res.end(req.method === "HEAD" ? undefined : cached.raw);
}

function toCachedHtml(html: string): CachedAsset {
  const raw = new Uint8Array(Buffer.from(html, "utf8"));
  return {
    raw,
    gzip: new Uint8Array(gzipSync(raw)),
    contentType: "text/html; charset=utf-8",
  };
}

export async function startStressServer(
  rinRoot = resolve(import.meta.dir, "../.."),
): Promise<StressServerHandle> {
  const webClientDir = resolve(rinRoot, ".rin/dist/web/client");
  const adminDir = resolve(rinRoot, ".rin/dist/admin");
  const assets = loadClientManifestAssets(webClientDir);
  const megaHtml = toCachedHtml(renderMegaArticleHtml(assets));
  const homeHtml = toCachedHtml(renderHomeSsrHtml(assets));

  const assetCache = new Map<string, CachedAsset>();

  const readCachedAsset = (fullPath: string): CachedAsset | null => {
    const existing = assetCache.get(fullPath);
    if (existing) return existing;
    if (!existsSync(fullPath) || !statSync(fullPath).isFile()) return null;
    const raw = new Uint8Array(readFileSync(fullPath));
    const ext = extname(fullPath).toLowerCase();
    const entry: CachedAsset = {
      raw,
      contentType: MIME_MAP[ext] ?? "application/octet-stream",
    };
    if (COMPRESSIBLE_EXTS.has(ext) && raw.byteLength >= 256) {
      entry.gzip = new Uint8Array(gzipSync(raw));
    }
    if (assetCache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = assetCache.keys().next().value;
      if (oldestKey) assetCache.delete(oldestKey);
    }
    assetCache.set(fullPath, entry);
    return entry;
  };

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const { pathname, searchParams } = url;

    if (pathname === "/stress/mega-article") {
      writeCompressed(req, res, megaHtml, "no-store");
      return;
    }
    if (pathname === "/stress/home" || pathname === "/") {
      writeCompressed(req, res, homeHtml, "no-store");
      return;
    }
    if (pathname.startsWith("/stress-media/")) {
      const spec = resolveSyntheticImageSpec(pathname, searchParams);
      if (!spec) {
        res.writeHead(404);
        res.end("Not Found");
        return;
      }
      writeSyntheticImageResponse(req, res, spec.totalBytes, spec.seed);
      return;
    }
    if (pathname.startsWith("/api/v1/")) {
      handleAdminApiMock(pathname, res);
      return;
    }
    if (pathname === "/admin" || pathname.startsWith("/admin/")) {
      const sub =
        pathname === "/admin" || pathname === "/admin/"
          ? "/index.html"
          : pathname.slice("/admin".length);
      if (sub.startsWith("/assets/")) {
        const filePath = safeJoin(adminDir, sub);
        const cached = filePath ? readCachedAsset(filePath) : null;
        if (!cached) {
          res.writeHead(404);
          res.end("Not Found");
          return;
        }
        writeCompressed(req, res, cached, "public, max-age=31536000, immutable");
        return;
      }
      const candidate = safeJoin(adminDir, sub);
      const exact = candidate ? readCachedAsset(candidate) : null;
      if (exact) {
        writeCompressed(req, res, exact, "no-store");
        return;
      }
      const fallback = readCachedAsset(resolve(adminDir, "index.html"));
      if (!fallback) {
        res.writeHead(500);
        res.end("Admin build missing");
        return;
      }
      writeCompressed(req, res, fallback, "no-store");
      return;
    }
    if (pathname.startsWith("/assets/")) {
      const filePath = safeJoin(webClientDir, pathname);
      const cached = filePath ? readCachedAsset(filePath) : null;
      if (!cached) {
        res.writeHead(404);
        res.end("Not Found");
        return;
      }
      writeCompressed(req, res, cached, "public, max-age=31536000, immutable");
      return;
    }
    res.writeHead(404);
    res.end("Not Found");
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", rejectListen);
      resolveListen();
    });
  });

  const addr = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${addr.port}`,
    port: addr.port,
    assets,
    stop() {
      server.closeAllConnections?.();
      server.close();
    },
  };
}
