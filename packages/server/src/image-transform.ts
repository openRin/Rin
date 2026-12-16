import { resolveImagesBinding } from "./cf-bindings.ts";
import type { RinEnv } from "./env.ts";
import { buildSafeBlobHeaders } from "./storage.ts";

export type ImageFitMode = "scale-down" | "contain" | "cover" | "crop" | "pad";
export type ImageOutputMime =
  "image/jpeg" | "image/png" | "image/webp" | "image/avif" | "image/gif";

export interface ParsedImageTransform {
  width?: number;
  height?: number;
  fit?: ImageFitMode;
  quality: number;
  format: ImageOutputMime;
  varyAccept: boolean;
}

const VALID_FITS = new Set<ImageFitMode>(["scale-down", "contain", "cover", "crop", "pad"]);
const TRANSFORMABLE_SOURCE_TYPES = new Set<string>([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/avif",
  "image/gif",
]);

function parsePositiveInt(raw: string | null, min: number, max: number): number | undefined {
  if (!raw) return undefined;
  const num = Number.parseInt(raw, 10);
  if (!Number.isFinite(num) || num <= 0) return undefined;
  return Math.min(max, Math.max(min, num));
}

function resolveAutoOutputMime(
  acceptHeader: string | null,
  sourceContentType: string,
): ImageOutputMime {
  const accept = (acceptHeader ?? "").toLowerCase();
  const baseSource = sourceContentType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (baseSource === "image/gif") {
    return accept.includes("image/webp") ? "image/webp" : "image/gif";
  }
  if (accept.includes("image/avif")) return "image/avif";
  if (accept.includes("image/webp")) return "image/webp";
  if (baseSource === "image/png") return "image/png";
  return "image/jpeg";
}

function normalizeFormatParam(
  rawFormat: string | null,
  acceptHeader: string | null,
  sourceContentType: string,
): { format: ImageOutputMime; varyAccept: boolean } {
  const fmt = (rawFormat ?? "").trim().toLowerCase();
  if (!fmt || fmt === "auto") {
    return {
      format: resolveAutoOutputMime(acceptHeader, sourceContentType),
      varyAccept: true,
    };
  }
  if (fmt === "avif") return { format: "image/avif", varyAccept: false };
  if (fmt === "webp") return { format: "image/webp", varyAccept: false };
  if (fmt === "gif") return { format: "image/gif", varyAccept: false };
  if (fmt === "png") return { format: "image/png", varyAccept: false };
  if (fmt === "jpg" || fmt === "jpeg") return { format: "image/jpeg", varyAccept: false };
  return {
    format: resolveAutoOutputMime(acceptHeader, sourceContentType),
    varyAccept: true,
  };
}

export function parseImageTransformParams(
  url: URL,
  acceptHeader: string | null,
  sourceContentType = "image/jpeg",
): ParsedImageTransform | null {
  const sp = url.searchParams;
  const width = parsePositiveInt(sp.get("w") ?? sp.get("width"), 16, 4096);
  const height = parsePositiveInt(sp.get("h") ?? sp.get("height"), 16, 4096);
  const qualityRaw = parsePositiveInt(sp.get("q") ?? sp.get("quality"), 1, 100);
  const fitRaw = (sp.get("fit") ?? "").trim().toLowerCase() as ImageFitMode;
  const formatParam = sp.get("f") ?? sp.get("format");

  const hasAnyParam =
    width !== undefined ||
    height !== undefined ||
    qualityRaw !== undefined ||
    Boolean(fitRaw && VALID_FITS.has(fitRaw)) ||
    Boolean(formatParam && formatParam.trim().length > 0);

  if (!hasAnyParam) {
    return null;
  }

  const fit = VALID_FITS.has(fitRaw) ? fitRaw : width || height ? "scale-down" : undefined;
  const quality = qualityRaw ?? 82;
  const { format, varyAccept } = normalizeFormatParam(formatParam, acceptHeader, sourceContentType);

  return {
    width,
    height,
    fit,
    quality,
    format,
    varyAccept,
  };
}

function isTransformableContentType(contentType: string): boolean {
  const base = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  return TRANSFORMABLE_SOURCE_TYPES.has(base);
}

/**
 * Transform an image blob response via Cloudflare Images binding when bound and query params
 * request resizing/re-encoding, gracefully passing through or falling back to original bytes.
 */
export async function maybeTransformImageResponse(
  env: RinEnv,
  request: Request,
  sourceResponse: Response,
): Promise<Response> {
  if (request.method !== "GET" || sourceResponse.status !== 200 || !sourceResponse.body) {
    return sourceResponse;
  }

  const contentType = sourceResponse.headers.get("content-type") ?? "";
  if (!isTransformableContentType(contentType)) {
    return sourceResponse;
  }

  const url = new URL(request.url);
  const parsed = parseImageTransformParams(url, request.headers.get("accept"), contentType);
  if (!parsed) {
    return sourceResponse;
  }

  const images = resolveImagesBinding(env);
  if (!images) {
    const headers = new Headers(sourceResponse.headers);
    headers.set("X-Rin-Image-Transform", "passthrough");
    return new Response(sourceResponse.body, {
      status: sourceResponse.status,
      statusText: sourceResponse.statusText,
      headers,
    });
  }

  const [transformStream, fallbackStream] = sourceResponse.body.tee();

  try {
    let transformer = images.binding.input(transformStream);
    if (parsed.width !== undefined || parsed.height !== undefined || parsed.fit !== undefined) {
      transformer = transformer.transform({
        ...(parsed.width !== undefined ? { width: parsed.width } : {}),
        ...(parsed.height !== undefined ? { height: parsed.height } : {}),
        ...(parsed.fit !== undefined ? { fit: parsed.fit } : {}),
      });
    }

    const baseSource = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
    const isAnimatedSource = baseSource === "image/gif" || baseSource === "image/webp";

    const result = await transformer.output({
      format: parsed.format,
      quality: parsed.quality,
      ...(isAnimatedSource ? { anim: true } : {}),
    });

    void fallbackStream.cancel().catch(() => {});

    const safeHeaders = buildSafeBlobHeaders(sourceResponse.headers, parsed.format);
    safeHeaders.set("Content-Type", result.contentType() || parsed.format);
    safeHeaders.delete("Content-Length");
    safeHeaders.delete("ETag");
    safeHeaders.set("X-Rin-Image-Transform", "cf-images");
    if (parsed.varyAccept) {
      safeHeaders.append("Vary", "Accept");
    }

    return new Response(result.image(), {
      status: 200,
      headers: safeHeaders,
    });
  } catch (err) {
    console.warn("Cloudflare Images transform failed, falling back to original blob:", err);
    void transformStream.cancel().catch(() => {});
    const fallbackHeaders = new Headers(sourceResponse.headers);
    fallbackHeaders.set("X-Rin-Image-Transform", "fallback-original");
    return new Response(fallbackStream, {
      status: sourceResponse.status,
      statusText: sourceResponse.statusText,
      headers: fallbackHeaders,
    });
  }
}
