import { Buffer } from "node:buffer";

const IMAGE_URL_RE = /!\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)|<img\b[^>]*\bsrc=["']([^"']+)["']/gi;
const DATA_IMAGE_RE = /data:image\/([a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)/gi;
const MAX_INLINE_IMAGE_BYTES = 10 * 1024 * 1024;

const DATA_IMAGE_MIME_MAP: Record<string, { mimeType: string; ext: string }> = {
  png: { mimeType: "image/png", ext: "png" },
  jpeg: { mimeType: "image/jpeg", ext: "jpg" },
  jpg: { mimeType: "image/jpeg", ext: "jpg" },
  webp: { mimeType: "image/webp", ext: "webp" },
  gif: { mimeType: "image/gif", ext: "gif" },
  avif: { mimeType: "image/avif", ext: "avif" },
  "svg+xml": { mimeType: "image/svg+xml", ext: "svg" },
};

const EXT_TO_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
  svg: "image/svg+xml",
};

function decodeBase64Bytes(rawBase64: string): Uint8Array | null {
  try {
    const clean = rawBase64.replace(/\s+/g, "");
    if (!clean || clean.length * 0.75 > MAX_INLINE_IMAGE_BYTES + 4) {
      return null;
    }
    const buf = Buffer.from(clean, "base64");
    if (buf.byteLength === 0 || buf.byteLength > MAX_INLINE_IMAGE_BYTES) {
      return null;
    }
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  } catch {
    return null;
  }
}

export function extractInlineDataImagesToRelative(
  text: string,
  allocateFile: (mimeType: string, ext: string, bytes: Uint8Array, dedupeKey: string) => string,
): string {
  if (!text?.includes("data:image/")) {
    return text;
  }
  return text.replace(DATA_IMAGE_RE, (full, rawSubType: string, rawBase64: string) => {
    const subType = rawSubType.toLowerCase();
    const spec = DATA_IMAGE_MIME_MAP[subType];
    if (!spec) return full;
    const dedupeKey = `data:image/${subType};base64,${rawBase64.replace(/\s+/g, "")}`;
    const bytes = decodeBase64Bytes(rawBase64);
    if (!bytes) return full;
    return allocateFile(spec.mimeType, spec.ext, bytes, dedupeKey);
  });
}

export function extractImageUrlsFromText(text: string): string[] {
  if (!text) return [];
  const urls: string[] = [];
  for (const match of text.matchAll(IMAGE_URL_RE)) {
    const raw = (match[1] ?? match[2] ?? "").trim();
    if (raw && !raw.startsWith("data:")) {
      urls.push(raw);
    }
  }
  return urls;
}

export function rewriteImageUrls(text: string, urlMap: ReadonlyMap<string, string>): string {
  if (!text || urlMap.size === 0) return text;
  let next = text;
  for (const [oldUrl, newUrl] of urlMap) {
    if (oldUrl !== newUrl && next.includes(oldUrl)) {
      next = next.split(oldUrl).join(newUrl);
    }
  }
  return next;
}

export function isSvgPathOrMime(path: string, mimeType?: string): boolean {
  return path.toLowerCase().endsWith(".svg") || Boolean(mimeType?.toLowerCase().includes("svg"));
}

export function inferMimeFromPath(path: string): string {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  return EXT_TO_MIME[ext] ?? "application/octet-stream";
}
