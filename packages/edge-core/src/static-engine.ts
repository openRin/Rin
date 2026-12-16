import type { Disposer } from "@openrin/plugin-kernel";
import type { EdgeBlobDriver } from "./drivers/blob-driver.ts";
import type { EdgeD1Driver } from "./drivers/d1-driver.ts";
import type { EdgeExecutionContext } from "./drivers/types.ts";

export const EDGE_STATIC_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS static_pages (
  path         TEXT PRIMARY KEY,
  plugin_id    TEXT NOT NULL,
  content_type TEXT NOT NULL DEFAULT 'text/html; charset=utf-8',
  etag         TEXT NOT NULL,
  tags_hash    TEXT NOT NULL,
  render_epoch INTEGER NOT NULL,
  r2_key       TEXT,
  updated_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_static_pages_plugin ON static_pages(plugin_id);

CREATE TABLE IF NOT EXISTS static_tag_index (
  tag       TEXT NOT NULL,
  path      TEXT NOT NULL,
  plugin_id TEXT NOT NULL,
  PRIMARY KEY (tag, path)
);
CREATE INDEX IF NOT EXISTS idx_static_tag_path   ON static_tag_index(path);
CREATE INDEX IF NOT EXISTS idx_static_tag_plugin ON static_tag_index(plugin_id);

CREATE TABLE IF NOT EXISTS static_revalidation_queue (
  path         TEXT PRIMARY KEY,
  plugin_id    TEXT NOT NULL,
  reason_tag   TEXT NOT NULL,
  target_epoch INTEGER NOT NULL,
  status       TEXT NOT NULL DEFAULT 'pending',
  attempts     INTEGER NOT NULL DEFAULT 0,
  lease_until  INTEGER NOT NULL DEFAULT 0,
  updated_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_reval_pending ON static_revalidation_queue(status, lease_until);
`;

export interface StaticCacheAdapter {
  match(request: Request): Promise<Response | undefined>;
  put(request: Request, response: Response): Promise<void>;
  delete(request: Request): Promise<boolean>;
}

export interface StaticRenderContext {
  readonly req: Request;
  readonly url: URL;
  readonly params: Record<string, string>;
  depend(tag: string): void;
}

export type StaticPageRenderResult =
  | Response
  | string
  | {
      readonly body: string | ReadableStream<Uint8Array>;
      readonly contentType?: string;
      readonly status?: number;
      readonly headers?: Record<string, string>;
      readonly tags?: readonly string[];
    };

export interface StaticPageDefinition {
  readonly pluginId: string;
  readonly path: string;
  readonly varyQuery?: readonly string[];
  readonly tags?: (ctx: StaticRenderContext) => readonly string[] | Promise<readonly string[]>;
  readonly paths?: () => readonly string[] | Promise<readonly string[]>;
  render(ctx: StaticRenderContext): Promise<StaticPageRenderResult> | StaticPageRenderResult;
}

interface CompiledPage {
  readonly def: StaticPageDefinition;
  readonly paramNames: string[];
  readonly regex: RegExp;
}

function compilePathPattern(pattern: string): { paramNames: string[]; regex: RegExp } {
  const paramNames: string[] = [];
  if (pattern === "*" || pattern === "/*") {
    return { paramNames, regex: /^\/.*$/ };
  }
  const escaped = pattern
    .split("/")
    .map((seg) => {
      if (seg.startsWith(":")) {
        paramNames.push(seg.slice(1));
        return "([^/]+)";
      }
      if (seg === "*") {
        paramNames.push("wildcard");
        return "(.*)";
      }
      return seg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    })
    .join("/");
  return { paramNames, regex: new RegExp(`^${escaped}$`) };
}

async function sha256Short(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", data);
  const bytes = new Uint8Array(digest);
  let hex = "";
  for (let i = 0; i < 8; i++) {
    hex += bytes[i]!.toString(16).padStart(2, "0");
  }
  return hex;
}

function defaultCacheAdapter(): StaticCacheAdapter | null {
  if (typeof caches !== "undefined" && "default" in caches) {
    return (caches as unknown as { default: StaticCacheAdapter }).default;
  }
  return null;
}

function normalizePathKey(url: URL, varyQuery?: readonly string[]): string {
  if (!varyQuery || varyQuery.length === 0) return url.pathname;
  const sp = new URLSearchParams();
  for (const key of [...varyQuery].sort()) {
    const val = url.searchParams.get(key);
    if (val !== null && val !== "") sp.set(key, val);
  }
  const qs = sp.toString();
  return qs ? `${url.pathname}?${qs}` : url.pathname;
}

function toR2MirrorKey(pathKey: string): string {
  const clean = pathKey.replace(/^\/+/, "").replace(/[^a-zA-Z0-9._/?=&-]/g, "_");
  return `mirror/${clean || "index"}.html`;
}

export class StaticEngineService {
  private readonly pages: CompiledPage[] = [];
  private readonly db: EdgeD1Driver | null;
  private readonly blob: EdgeBlobDriver | null;
  private readonly cache: StaticCacheAdapter | null;
  private readonly globalEscalationThreshold: number;
  private currentEpoch = 1;
  private readonly epochPath = "/__cf_meta/epoch";

  constructor(options?: {
    db?: EdgeD1Driver | null;
    blob?: EdgeBlobDriver | null;
    cache?: StaticCacheAdapter | null;
    globalEscalationThreshold?: number;
  }) {
    this.db = options?.db ?? null;
    this.blob = options?.blob ?? null;
    this.cache = options?.cache === undefined ? defaultCacheAdapter() : options.cache;
    this.globalEscalationThreshold = options?.globalEscalationThreshold ?? 200;
  }

  get epoch(): number {
    return this.currentEpoch;
  }

  page(def: StaticPageDefinition): Disposer {
    const { paramNames, regex } = compilePathPattern(def.path);
    const compiled: CompiledPage = { def, paramNames, regex };
    this.pages.push(compiled);
    return () => {
      const idx = this.pages.indexOf(compiled);
      if (idx >= 0) this.pages.splice(idx, 1);
    };
  }

  matchPage(
    pathname: string,
  ): { page: StaticPageDefinition; params: Record<string, string> } | null {
    for (const item of this.pages) {
      const match = item.regex.exec(pathname);
      if (!match) continue;
      const params: Record<string, string> = {};
      for (let i = 0; i < item.paramNames.length; i++) {
        params[item.paramNames[i]!] = decodeURIComponent(match[i + 1] ?? "");
      }
      return { page: item.def, params };
    }
    return null;
  }

  private async bumpPopEpoch(origin: string): Promise<number> {
    this.currentEpoch++;
    if (this.cache) {
      const req = new Request(`${origin}${this.epochPath}`, { method: "GET" });
      await this.cache.put(
        req,
        new Response(JSON.stringify({ epoch: this.currentEpoch }), {
          headers: { "content-type": "application/json", "cache-control": "public, max-age=3600" },
        }),
      );
    }
    return this.currentEpoch;
  }

  async handleRequest(req: Request, execCtx?: EdgeExecutionContext): Promise<Response | null> {
    if (req.method !== "GET" && req.method !== "HEAD") return null;
    const url = new URL(req.url);
    const matched = this.matchPage(url.pathname);
    if (!matched) return null;

    const pathKey = normalizePathKey(url, matched.page.varyQuery);
    const cacheKey = new Request(`${url.origin}${pathKey}`, { method: "GET" });

    // 1. PoP Cache fast path: 0 SQL queries on HIT
    if (this.cache) {
      const epochKey = new Request(`${url.origin}${this.epochPath}`, { method: "GET" });
      const [cached, markerRes] = await Promise.all([
        this.cache.match(cacheKey),
        this.cache.match(epochKey),
      ]);
      if (cached) {
        let remoteEpoch = this.currentEpoch;
        if (markerRes) {
          try {
            const parsed = (await markerRes.clone().json()) as { epoch?: number };
            if (typeof parsed.epoch === "number") remoteEpoch = parsed.epoch;
          } catch {
            // ignore corrupt epoch marker
          }
        }
        const pageEpoch = Number(cached.headers.get("x-cf-static-epoch") ?? "0");
        if (pageEpoch >= remoteEpoch) {
          return cached;
        }
      }
    }

    // 2. Optional R2 Mirror fallback
    if (this.blob?.available) {
      const obj = await this.blob.get(toR2MirrorKey(pathKey));
      if (obj) {
        const res = new Response(obj.body, {
          status: 200,
          headers: {
            "content-type": obj.httpMetadata?.contentType ?? "text/html; charset=utf-8",
            "x-cf-static-epoch": String(this.currentEpoch),
            "x-cf-static-source": "r2-mirror",
            "cache-control": "public, max-age=60, s-maxage=300",
          },
        });
        if (this.cache) {
          const putPromise = this.cache.put(cacheKey, res.clone());
          execCtx?.waitUntil(putPromise);
        }
        return res;
      }
    }

    // 3. Render from plugin handler + auto-capture tags
    const rendered = await this.renderAndRecord(
      req,
      url,
      pathKey,
      matched.page,
      matched.params,
      execCtx,
    );
    if (this.cache && rendered.status === 200) {
      const putPromise = this.cache.put(cacheKey, rendered.clone());
      execCtx?.waitUntil(putPromise);
    }
    return rendered;
  }

  private async renderAndRecord(
    req: Request,
    url: URL,
    pathKey: string,
    page: StaticPageDefinition,
    params: Record<string, string>,
    execCtx?: EdgeExecutionContext,
  ): Promise<Response> {
    const tagSet = new Set<string>();
    const ctx: StaticRenderContext = {
      req,
      url,
      params,
      depend(tag: string) {
        if (tag) tagSet.add(tag);
      },
    };
    if (page.tags) {
      for (const t of await page.tags(ctx)) tagSet.add(t);
    }

    const raw = await page.render(ctx);
    let response: Response;
    let bodyTextForHash: string | null = null;

    if (raw instanceof Response) {
      response = raw;
    } else if (typeof raw === "string") {
      bodyTextForHash = raw;
      response = new Response(raw, {
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "public, max-age=60, s-maxage=300",
        },
      });
    } else {
      if (raw.tags) {
        for (const t of raw.tags) tagSet.add(t);
      }
      if (typeof raw.body === "string") bodyTextForHash = raw.body;
      response = new Response(raw.body, {
        status: raw.status ?? 200,
        headers: {
          "content-type": raw.contentType ?? "text/html; charset=utf-8",
          "cache-control": "public, max-age=60, s-maxage=300",
          ...(raw.headers ?? {}),
        },
      });
    }

    const headers = new Headers(response.headers);
    headers.set("x-cf-static-epoch", String(this.currentEpoch));
    const finalRes = new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });

    if (this.db && finalRes.status === 200 && bodyTextForHash !== null) {
      const syncPromise = this.syncIndex(
        pathKey,
        page.pluginId,
        headers.get("content-type") ?? "text/html; charset=utf-8",
        bodyTextForHash,
        [...tagSet].sort(),
        this.currentEpoch,
      );
      if (execCtx) {
        execCtx.waitUntil(syncPromise);
      } else {
        await syncPromise;
      }
    }

    return finalRes;
  }

  private async syncIndex(
    pathKey: string,
    pluginId: string,
    contentType: string,
    bodyText: string,
    sortedTags: string[],
    epoch: number,
  ): Promise<{ changedContent: boolean; changedTags: boolean; etag: string }> {
    if (!this.db) return { changedContent: false, changedTags: false, etag: "" };
    const [etag, tagsHash] = await Promise.all([
      sha256Short(bodyText),
      sha256Short(sortedTags.join("\n")),
    ]);

    const prev = await this.db.first<{ etag: string; tags_hash: string }>(
      "SELECT etag, tags_hash FROM static_pages WHERE path = ? LIMIT 1",
      [pathKey],
    );
    const changedContent = !prev || prev.etag !== etag;
    const changedTags = !prev || prev.tags_hash !== tagsHash;
    const r2Key = this.blob?.available ? toR2MirrorKey(pathKey) : null;

    if (changedContent && this.blob?.available && r2Key) {
      await this.blob.put(r2Key, bodyText, { httpMetadata: { contentType } });
    }

    if (changedContent || changedTags) {
      await this.db.exec(
        "INSERT INTO static_pages (path, plugin_id, content_type, etag, tags_hash, render_epoch, r2_key, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(path) DO UPDATE SET etag = excluded.etag, tags_hash = excluded.tags_hash, render_epoch = excluded.render_epoch, r2_key = excluded.r2_key, updated_at = excluded.updated_at",
        [pathKey, pluginId, contentType, etag, tagsHash, epoch, r2Key, Date.now()],
      );
    }

    if (changedTags) {
      const stmts = [
        this.db.prepare("DELETE FROM static_tag_index WHERE path = ?").bind(pathKey),
        ...sortedTags.map((tag) =>
          this.db!.prepare(
            "INSERT OR IGNORE INTO static_tag_index (tag, path, plugin_id) VALUES (?, ?, ?)",
          ).bind(tag, pathKey, pluginId),
        ),
      ];
      await this.db.batch(stmts);
    }

    return { changedContent, changedTags, etag };
  }

  async invalidate(
    tags: string | readonly string[],
    options?: { origin?: string; execCtx?: EdgeExecutionContext },
  ): Promise<{
    mode: "pop-epoch" | "r2-incremental" | "r2-escalated";
    affectedPaths: number;
    epoch: number;
  }> {
    const tagList = (Array.isArray(tags) ? tags : [tags]).filter(Boolean) as string[];
    const origin = options?.origin ?? "https://localhost";

    if (!this.blob?.available || !this.db || tagList.length === 0) {
      const epoch = await this.bumpPopEpoch(origin);
      return { mode: "pop-epoch", affectedPaths: 0, epoch };
    }

    const placeholders = tagList.map(() => "?").join(", ");
    const rows = await this.db.query<{ path: string; plugin_id: string }>(
      `SELECT DISTINCT path, plugin_id FROM static_tag_index WHERE tag IN (${placeholders})`,
      tagList,
    );

    if (rows.length > this.globalEscalationThreshold) {
      const epoch = await this.bumpPopEpoch(origin);
      return { mode: "r2-escalated", affectedPaths: rows.length, epoch };
    }

    const nextEpoch = ++this.currentEpoch;
    const now = Date.now();
    const reasonTag = tagList[0]!;
    const stmts = rows.map((row) =>
      this.db!.prepare(
        "INSERT INTO static_revalidation_queue (path, plugin_id, reason_tag, target_epoch, status, attempts, lease_until, updated_at) VALUES (?, ?, ?, ?, 'pending', 0, 0, ?) ON CONFLICT(path) DO UPDATE SET target_epoch = MAX(target_epoch, excluded.target_epoch), reason_tag = excluded.reason_tag, status = 'pending', updated_at = excluded.updated_at",
      ).bind(row.path, row.plugin_id, reasonTag, nextEpoch, now),
    );
    await this.db.batch(stmts);

    const drainPromise = this.drainRevalidations(25, origin);
    if (options?.execCtx) {
      options.execCtx.waitUntil(drainPromise);
    } else {
      await drainPromise;
    }

    return { mode: "r2-incremental", affectedPaths: rows.length, epoch: nextEpoch };
  }

  async drainRevalidations(
    limit = 25,
    origin = "https://localhost",
  ): Promise<{ processed: number; skippedUnchanged: number; requeued: number }> {
    if (!this.db) return { processed: 0, skippedUnchanged: 0, requeued: 0 };
    const now = Date.now();
    const due = await this.db.query<{ path: string; plugin_id: string; target_epoch: number }>(
      "SELECT path, plugin_id, target_epoch FROM static_revalidation_queue WHERE (status = 'pending' OR (status = 'running' AND lease_until < ?)) ORDER BY updated_at ASC LIMIT ?",
      [now, limit],
    );

    let processed = 0;
    let skippedUnchanged = 0;
    let requeued = 0;

    for (const item of due) {
      const leaseUntil = Date.now() + 30_000;
      await this.db.exec(
        "UPDATE static_revalidation_queue SET status = 'running', lease_until = ?, attempts = attempts + 1, updated_at = ? WHERE path = ?",
        [leaseUntil, Date.now(), item.path],
      );

      const url = new URL(item.path, origin);
      const matched = this.matchPage(url.pathname);
      if (!matched) {
        await this.db.exec("DELETE FROM static_revalidation_queue WHERE path = ?", [item.path]);
        continue;
      }

      const req = new Request(url.toString(), { method: "GET" });
      const res = await this.renderAndRecord(req, url, item.path, matched.page, matched.params);
      processed++;
      if (this.cache && res.status === 200) {
        await this.cache.delete(new Request(`${url.origin}${item.path}`, { method: "GET" }));
      }
      if (res.status !== 200) {
        skippedUnchanged++;
      }

      // Version fencing: if a newer write bumped target_epoch while we rendered, keep pending
      const latest = await this.db.first<{ target_epoch: number }>(
        "SELECT target_epoch FROM static_revalidation_queue WHERE path = ? LIMIT 1",
        [item.path],
      );
      if (latest && latest.target_epoch > item.target_epoch) {
        await this.db.exec(
          "UPDATE static_revalidation_queue SET status = 'pending', lease_until = 0, updated_at = ? WHERE path = ?",
          [Date.now(), item.path],
        );
        requeued++;
      } else {
        await this.db.exec("DELETE FROM static_revalidation_queue WHERE path = ?", [item.path]);
      }
    }

    return { processed, skippedUnchanged, requeued };
  }
}
