import type {
  CdpDataReceived,
  CdpLoadingFailed,
  CdpLoadingFinished,
  CdpRequestWillBeSent,
  CdpResponseReceived,
} from "./cdp.ts";

export type ResourceCategory = "script" | "stylesheet" | "image" | "font" | "fetch" | "other";

export interface CategoryStats {
  count: number;
  encodedBytes: number;
  decodedBytes: number;
}

export interface TrackedRequest {
  requestId: string;
  url: string;
  category: ResourceCategory;
  status: number;
  encodedBytes: number;
  decodedBytes: number;
  finished: boolean;
  failed: boolean;
}

export interface UrlHitSummary {
  count: number;
  encodedBytes: number;
  decodedBytes: number;
  urls: string[];
}

export interface NetworkSnapshot {
  totalRequests: number;
  totalEncodedBytes: number;
  totalDecodedBytes: number;
  jsCssEncodedBytes: number;
  jsCssDecodedBytes: number;
  byCategory: Record<ResourceCategory, CategoryStats>;
  giantRaw: UrlHitSummary;
  giantVariant: UrlHitSummary;
  unvariedLazy: UrlHitSummary;
  requests: TrackedRequest[];
}

export const ALL_CATEGORIES: readonly ResourceCategory[] = [
  "script",
  "stylesheet",
  "image",
  "font",
  "fetch",
  "other",
];

const GIANT_RAW_RE = /\/stress-media\/giant-200mb-\d+\.png$/;
const GIANT_VARIANT_RE = /\/stress-media\/giant-200mb-\d+\.png\?w=\d+/;
const UNVARIED_LAZY_RE = /\/stress-media\/unvaried-lazy-20mb\.png/;

export function classifyResourceType(
  cdpType?: string,
  mimeType?: string,
  url = "",
): ResourceCategory {
  const t = (cdpType ?? "").toLowerCase();
  if (t === "script") return "script";
  if (t === "stylesheet") return "stylesheet";
  if (t === "image") return "image";
  if (t === "font") return "font";
  if (t === "fetch" || t === "xhr") return "fetch";

  const mime = (mimeType ?? "").toLowerCase();
  if (mime.includes("javascript") || mime.includes("ecmascript")) return "script";
  if (mime.includes("css")) return "stylesheet";
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("font/") || mime.includes("woff")) return "font";
  if (mime.includes("json")) return "fetch";

  const clean = url.split("?")[0]?.toLowerCase() ?? "";
  if (clean.endsWith(".js") || clean.endsWith(".mjs")) return "script";
  if (clean.endsWith(".css")) return "stylesheet";
  if (/\.(png|jpe?g|webp|avif|gif|svg|ico)$/.test(clean)) return "image";
  if (/\.(woff2?|ttf|otf|eot)$/.test(clean)) return "font";
  return "other";
}

function emptyCategoryMap(): Record<ResourceCategory, CategoryStats> {
  return {
    script: { count: 0, encodedBytes: 0, decodedBytes: 0 },
    stylesheet: { count: 0, encodedBytes: 0, decodedBytes: 0 },
    image: { count: 0, encodedBytes: 0, decodedBytes: 0 },
    font: { count: 0, encodedBytes: 0, decodedBytes: 0 },
    fetch: { count: 0, encodedBytes: 0, decodedBytes: 0 },
    other: { count: 0, encodedBytes: 0, decodedBytes: 0 },
  };
}

export class NetworkMetricsCollector {
  private readonly entries = new Map<string, TrackedRequest>();

  reset(): void {
    this.entries.clear();
  }

  onRequestWillBeSent(evt: CdpRequestWillBeSent): void {
    if (evt.request.url.startsWith("data:") || evt.request.url.startsWith("blob:")) return;
    if (!this.entries.has(evt.requestId)) {
      this.entries.set(evt.requestId, {
        requestId: evt.requestId,
        url: evt.request.url,
        category: classifyResourceType(evt.type, undefined, evt.request.url),
        status: 0,
        encodedBytes: 0,
        decodedBytes: 0,
        finished: false,
        failed: false,
      });
    }
  }

  onResponseReceived(evt: CdpResponseReceived): void {
    if (evt.response.url.startsWith("data:") || evt.response.url.startsWith("blob:")) return;
    let rec = this.entries.get(evt.requestId);
    if (!rec) {
      rec = {
        requestId: evt.requestId,
        url: evt.response.url,
        category: classifyResourceType(evt.type, evt.response.mimeType, evt.response.url),
        status: evt.response.status,
        encodedBytes: 0,
        decodedBytes: 0,
        finished: false,
        failed: false,
      };
      this.entries.set(evt.requestId, rec);
    } else {
      rec.url = evt.response.url;
      rec.status = evt.response.status;
      rec.category = classifyResourceType(evt.type, evt.response.mimeType, evt.response.url);
    }
    if (
      typeof evt.response.encodedDataLength === "number" &&
      evt.response.encodedDataLength > rec.encodedBytes
    ) {
      rec.encodedBytes = evt.response.encodedDataLength;
    }
  }

  onDataReceived(evt: CdpDataReceived): void {
    const rec = this.entries.get(evt.requestId);
    if (!rec) return;
    if (evt.dataLength > 0) {
      rec.decodedBytes += evt.dataLength;
    }
  }

  onLoadingFinished(evt: CdpLoadingFinished): void {
    const rec = this.entries.get(evt.requestId);
    if (!rec) return;
    rec.finished = true;
    if (evt.encodedDataLength > 0) {
      rec.encodedBytes = evt.encodedDataLength;
    }
    if (rec.decodedBytes === 0 && rec.encodedBytes > 0) {
      rec.decodedBytes = rec.encodedBytes;
    }
  }

  onLoadingFailed(evt: CdpLoadingFailed): void {
    const rec = this.entries.get(evt.requestId);
    if (!rec) return;
    rec.failed = true;
  }

  snapshot(): NetworkSnapshot {
    const byCategory = emptyCategoryMap();
    const giantRaw: UrlHitSummary = { count: 0, encodedBytes: 0, decodedBytes: 0, urls: [] };
    const giantVariant: UrlHitSummary = { count: 0, encodedBytes: 0, decodedBytes: 0, urls: [] };
    const unvariedLazy: UrlHitSummary = { count: 0, encodedBytes: 0, decodedBytes: 0, urls: [] };
    const requests: TrackedRequest[] = [];

    let totalRequests = 0;
    let totalEncodedBytes = 0;
    let totalDecodedBytes = 0;

    for (const rec of this.entries.values()) {
      requests.push({ ...rec });
      totalRequests += 1;
      totalEncodedBytes += rec.encodedBytes;
      totalDecodedBytes += rec.decodedBytes;
      const bucket = byCategory[rec.category];
      bucket.count += 1;
      bucket.encodedBytes += rec.encodedBytes;
      bucket.decodedBytes += rec.decodedBytes;

      let pathname = rec.url;
      let pathWithQuery = rec.url;
      try {
        const parsed = new URL(rec.url);
        pathname = parsed.pathname;
        pathWithQuery = `${parsed.pathname}${parsed.search}`;
      } catch {
        // Keep raw URL string for synthetic tests.
      }

      if (GIANT_RAW_RE.test(pathWithQuery)) {
        giantRaw.count += 1;
        giantRaw.encodedBytes += rec.encodedBytes;
        giantRaw.decodedBytes += rec.decodedBytes;
        giantRaw.urls.push(pathWithQuery);
      } else if (GIANT_VARIANT_RE.test(pathWithQuery)) {
        giantVariant.count += 1;
        giantVariant.encodedBytes += rec.encodedBytes;
        giantVariant.decodedBytes += rec.decodedBytes;
        giantVariant.urls.push(pathWithQuery);
      } else if (UNVARIED_LAZY_RE.test(pathname)) {
        unvariedLazy.count += 1;
        unvariedLazy.encodedBytes += rec.encodedBytes;
        unvariedLazy.decodedBytes += rec.decodedBytes;
        unvariedLazy.urls.push(pathWithQuery);
      }
    }

    const jsCssEncodedBytes = byCategory.script.encodedBytes + byCategory.stylesheet.encodedBytes;
    const jsCssDecodedBytes = byCategory.script.decodedBytes + byCategory.stylesheet.decodedBytes;

    return {
      totalRequests,
      totalEncodedBytes,
      totalDecodedBytes,
      jsCssEncodedBytes,
      jsCssDecodedBytes,
      byCategory,
      giantRaw,
      giantVariant,
      unvariedLazy,
      requests,
    };
  }
}
