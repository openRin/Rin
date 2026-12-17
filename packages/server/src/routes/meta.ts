import { buildVariantStorageKey, getFallbackPresetsForWidth } from "@openrin/contracts";
import { resolveImagesBinding } from "../cf-bindings.ts";
import type { ServerEnv } from "../env.ts";
import { maybeTransformImageResponse } from "../image-transform.ts";
import { Router } from "../router.ts";
import { DEFAULT_MEDIA_CACHE_CONTROL, resolveR2Bucket } from "../storage.ts";
import { serverTimingMiddleware } from "../timing.ts";
import {
  decodeBlobKey,
  FAVICON_CACHE_CONTROL,
  invalidateMetaSettingCaches,
  readCachedFaviconAndOptionalS3,
  readCachedMediaCacheControl,
  readCachedSiteFavicon,
  serveBlobKey,
} from "./meta-blob.ts";

export { invalidateMetaSettingCaches, readCachedSiteFavicon };

export interface PublicMetaAppOptions {
  extraRoutes?: ReadonlyArray<(app: Router<ServerEnv>) => void>;
}

export function createPublicMetaApp(options?: PublicMetaAppOptions) {
  const app = new Router<ServerEnv>();
  app.use("*", serverTimingMiddleware);

  for (const register of options?.extraRoutes ?? []) {
    register(app);
  }

  async function serveDynamicFavicon(c: {
    req: { path: string; method: string; url: string };
    env: ServerEnv["Bindings"];
    text: (t: string, s: 400 | 404 | 500) => Response;
  }): Promise<Response> {
    const method = c.req.method === "HEAD" ? "HEAD" : "GET";
    const needS3 = !resolveR2Bucket(c.env);
    const { favicon: siteFavicon, s3 } = await readCachedFaviconAndOptionalS3(c.env.DB, needS3);

    if (siteFavicon.startsWith("/blob/")) {
      const key = decodeBlobKey(siteFavicon);
      if (key) {
        try {
          const blobRes = await serveBlobKey(key, method, c.env, FAVICON_CACHE_CONTROL, s3);
          if (blobRes) return blobRes;
        } catch {
          // Degrade gracefully on transient storage failures
        }
      }
    } else if (/^https?:\/\//i.test(siteFavicon)) {
      return new Response(null, {
        status: 302,
        headers: {
          Location: siteFavicon,
          "Cache-Control": FAVICON_CACHE_CONTROL,
        },
      });
    }

    return new Response(method === "HEAD" ? null : "Not Found", {
      status: 404,
      headers: {
        "Cache-Control": "no-cache",
      },
    });
  }

  for (const faviconPath of ["/favicon.ico", "/favicon.png", "/apple-touch-icon.png"] as const) {
    app.get(faviconPath, serveDynamicFavicon);
  }

  app.get("/robots.txt", (c) => {
    const origin = new URL(c.req.url).origin;
    const lines = [
      "User-agent: *",
      "Allow: /",
      "Disallow: /admin/",
      "Disallow: /api/",
      `Sitemap: ${origin}/sitemap.xml`,
    ];
    return c.text(lines.join("\n"), 200, {
      "Cache-Control": "public, max-age=86400",
    });
  });

  async function serveBlob(c: {
    req: { raw: Request; path: string; method: string };
    env: ServerEnv["Bindings"];
    text: (t: string, s: 400 | 404 | 500) => Response;
  }) {
    const key = decodeBlobKey(c.req.path);
    if (!key) {
      return c.text("Bad Request", 400);
    }
    const method = c.req.method === "HEAD" ? "HEAD" : "GET";

    const mediaCacheControl = await readCachedMediaCacheControl(c.env.DB);
    const cacheOverride =
      mediaCacheControl !== DEFAULT_MEDIA_CACHE_CONTROL ? mediaCacheControl : undefined;

    if (
      method === "GET" &&
      !key.startsWith("_variants/") &&
      !(key.toLowerCase().endsWith(".gif") && !resolveImagesBinding(c.env))
    ) {
      const reqUrl = new URL(c.req.raw.url);
      const rawW = reqUrl.searchParams.get("w") ?? reqUrl.searchParams.get("width");
      if (rawW) {
        const w = Number.parseInt(rawW, 10);
        if (Number.isFinite(w) && w >= 16 && w <= 4096) {
          for (const preset of getFallbackPresetsForWidth(w)) {
            const variantKey = buildVariantStorageKey(key, preset);
            const variantRes = await serveBlobKey(variantKey, "GET", c.env, mediaCacheControl);
            if (variantRes) {
              const headers = new Headers(variantRes.headers);
              headers.set("X-Rin-Image-Transform", `pregenerated-${preset}`);
              return new Response(variantRes.body, {
                status: variantRes.status,
                statusText: variantRes.statusText,
                headers,
              });
            }
          }
        }
      }
    }

    const res = await serveBlobKey(key, method, c.env, cacheOverride);
    if (!res) {
      return c.text("Not Found", 404);
    }
    if (method === "GET") {
      return maybeTransformImageResponse(c.env, c.req.raw, res);
    }
    return res;
  }

  app.get("/blob/*", serveBlob);

  return app;
}
