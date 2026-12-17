import type { Disposer } from "@openrin/plugin-kernel";
import { CF_LIVE_BOOT_SCRIPT } from "./live-boot.ts";

export interface LiveFragmentContext {
  readonly req: Request;
  readonly url: string;
  readonly params: Record<string, unknown>;
}

export interface LiveFragmentDefinition {
  readonly cacheable?: boolean;
  readonly maxAge?: number;
  readonly trustedHtml?: boolean;
  readonly validate?: (params: unknown) => Record<string, unknown> | null;
  render(ctx: LiveFragmentContext): Promise<string> | string;
}

export interface LiveBatchItemInput {
  readonly id: string;
  readonly name: string;
  readonly params?: Record<string, unknown>;
}

export interface LiveBatchItemResult {
  readonly id: string;
  readonly status: "ok" | "disabled" | "error";
  readonly html?: string;
  readonly maxAge?: number;
}

export type LiveHtmlSanitizer = (html: string) => string | Promise<string>;

function defaultSanitizeHtml(html: string): string {
  return html
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function decodeBase64UrlUtf8(encoded: string): string {
  const normalized = encoded.replace(/-/g, "+").replace(/_/g, "/");
  const pad = normalized.length % 4;
  const padded = pad === 0 ? normalized : normalized + "=".repeat(4 - pad);
  const bin = atob(padded);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    bytes[i] = bin.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

export class LiveEngineService {
  private readonly fragments = new Map<string, LiveFragmentDefinition>();
  private readonly islands = new Map<string, string>();
  private readonly sanitizeHtml: LiveHtmlSanitizer;

  constructor(options?: { sanitizeHtml?: LiveHtmlSanitizer }) {
    this.sanitizeHtml = options?.sanitizeHtml ?? defaultSanitizeHtml;
  }

  fragment(name: string, def: LiveFragmentDefinition): Disposer {
    this.fragments.set(name, def);
    return () => {
      if (this.fragments.get(name) === def) {
        this.fragments.delete(name);
      }
    };
  }

  island(name: string, assetUrl: string): Disposer {
    this.islands.set(name, assetUrl);
    return () => {
      if (this.islands.get(name) === assetUrl) {
        this.islands.delete(name);
      }
    };
  }

  getIslandUrl(name: string): string | undefined {
    return this.islands.get(name);
  }

  listFragments(): string[] {
    return [...this.fragments.keys()];
  }

  listIslands(): Record<string, string> {
    return Object.fromEntries(this.islands.entries());
  }

  serveBootScript(): Response {
    return new Response(CF_LIVE_BOOT_SCRIPT, {
      status: 200,
      headers: {
        "content-type": "application/javascript; charset=utf-8",
        "cache-control": "public, max-age=3600",
      },
    });
  }

  async executeBatch(
    req: Request,
    url: string,
    items: readonly LiveBatchItemInput[],
  ): Promise<{
    results: LiveBatchItemResult[];
    allCacheable: boolean;
    minMaxAge: number;
  }> {
    let allCacheable = items.length > 0;
    let minMaxAge = 3600;

    const results = await Promise.all(
      items.slice(0, 32).map(async (item): Promise<LiveBatchItemResult> => {
        const def = this.fragments.get(item.name);
        if (!def) {
          allCacheable = false;
          return { id: item.id, status: "disabled" };
        }
        if (!def.cacheable) {
          allCacheable = false;
        } else if (typeof def.maxAge === "number") {
          minMaxAge = Math.min(minMaxAge, Math.max(0, def.maxAge));
        }

        let validatedParams: Record<string, unknown> = item.params ?? {};
        if (def.validate) {
          const checked = def.validate(item.params ?? {});
          if (!checked) {
            allCacheable = false;
            return { id: item.id, status: "error" };
          }
          validatedParams = checked;
        }

        try {
          const rawHtml = await def.render({ req, url, params: validatedParams });
          const html = def.trustedHtml ? rawHtml : await this.sanitizeHtml(rawHtml);
          return {
            id: item.id,
            status: "ok",
            html,
            ...(def.maxAge !== undefined ? { maxAge: def.maxAge } : {}),
          };
        } catch {
          allCacheable = false;
          return { id: item.id, status: "error" };
        }
      }),
    );

    return { results, allCacheable, minMaxAge };
  }

  async handleRequest(req: Request): Promise<Response | null> {
    const url = new URL(req.url);

    if (req.method === "GET" && url.pathname === "/_live/boot.js") {
      return this.serveBootScript();
    }

    if (req.method === "POST" && url.pathname === "/_live/batch") {
      let body: { url?: string; items?: LiveBatchItemInput[] };
      try {
        body = (await req.json()) as { url?: string; items?: LiveBatchItemInput[] };
      } catch {
        return new Response(JSON.stringify({ error: "Invalid JSON" }), {
          status: 400,
          headers: { "content-type": "application/json" },
        });
      }
      const items = Array.isArray(body.items) ? body.items : [];
      const { results } = await this.executeBatch(req, body.url ?? url.pathname, items);
      return new Response(JSON.stringify({ items: results }), {
        status: 200,
        headers: {
          "content-type": "application/json; charset=utf-8",
          "cache-control": "private, no-store",
        },
      });
    }

    if (req.method === "GET" && url.pathname === "/_live/f") {
      const encoded = url.searchParams.get("b");
      if (!encoded) {
        return new Response(JSON.stringify({ error: "Missing batch parameter" }), {
          status: 400,
          headers: { "content-type": "application/json" },
        });
      }
      let items: LiveBatchItemInput[] = [];
      let pageUrl = "/";
      try {
        const parsed = JSON.parse(decodeBase64UrlUtf8(encoded)) as {
          url?: string;
          items?: LiveBatchItemInput[];
        };
        items = Array.isArray(parsed.items) ? parsed.items : [];
        if (typeof parsed.url === "string") pageUrl = parsed.url;
      } catch {
        return new Response(JSON.stringify({ error: "Invalid batch encoding" }), {
          status: 400,
          headers: { "content-type": "application/json" },
        });
      }

      const { results, allCacheable, minMaxAge } = await this.executeBatch(req, pageUrl, items);
      return new Response(JSON.stringify({ items: results }), {
        status: 200,
        headers: {
          "content-type": "application/json; charset=utf-8",
          "cache-control": allCacheable
            ? `public, max-age=${minMaxAge}, s-maxage=${minMaxAge}`
            : "private, no-store",
        },
      });
    }

    return null;
  }
}
