import type { EdgeAssetsFetcher } from "./types.ts";

export class EdgeAssetsDriver {
  private readonly fetcher: EdgeAssetsFetcher | null;

  constructor(fetcher: EdgeAssetsFetcher | null | undefined) {
    this.fetcher = fetcher ?? null;
  }

  get available(): boolean {
    return this.fetcher !== null;
  }

  async fetch(req: Request): Promise<Response> {
    if (!this.fetcher) {
      return new Response("Not Found", { status: 404 });
    }
    return this.fetcher.fetch(req);
  }

  async serveAsset(
    req: Request,
    options?: { immutable?: boolean; noCacheHtml?: boolean },
  ): Promise<Response> {
    const res = await this.fetch(req);
    if (res.status === 404) return res;

    const headers = new Headers(res.headers);
    const contentType = headers.get("content-type") ?? "";
    if (options?.immutable) {
      headers.set("Cache-Control", "public, max-age=31536000, immutable");
    } else if (options?.noCacheHtml && contentType.includes("text/html")) {
      headers.set("Cache-Control", "no-cache, must-revalidate");
    }

    return new Response(res.body, {
      status: res.status,
      statusText: res.statusText,
      headers,
    });
  }
}
