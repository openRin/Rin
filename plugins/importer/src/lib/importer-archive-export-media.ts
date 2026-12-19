import type { ServerEnv } from "@openrin/server";
import type { StoredStorageConfig } from "@openrin/server/settings-store";
import { getStorageObject, readResponseBytesLimited } from "@openrin/server/storage";
import { isBlockedRemoteHost } from "@openrin/server/utils";

const MAX_EXPORT_IMAGE_BYTES = 10 * 1024 * 1024;
const EXPORT_FETCH_CONCURRENCY = 8;
const EXTERNAL_FETCH_TIMEOUT_MS = 3000;
const MAX_EXTERNAL_REDIRECTS = 3;

function assertSafeExternalUrl(rawUrl: string): URL {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Disallowed protocol: ${parsed.protocol}`);
  }
  if (parsed.username || parsed.password) {
    throw new Error("External URL must not contain credentials");
  }
  if (isBlockedRemoteHost(parsed.hostname)) {
    throw new Error(`Blocked remote host: ${parsed.hostname}`);
  }
  return parsed;
}

async function fetchExternalImageSafely(rawUrl: string): Promise<Response | null> {
  let currentUrl = rawUrl;
  for (let hop = 0; hop <= MAX_EXTERNAL_REDIRECTS; hop += 1) {
    const parsed = assertSafeExternalUrl(currentUrl);
    const res = await fetch(parsed.toString(), {
      redirect: "manual",
      signal: AbortSignal.timeout(EXTERNAL_FETCH_TIMEOUT_MS),
    });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      await res.body?.cancel().catch(() => {});
      if (!location || hop === MAX_EXTERNAL_REDIRECTS) {
        return null;
      }
      currentUrl = new URL(location, parsed).toString();
      continue;
    }
    return res;
  }
  return null;
}

export interface ExportMediaAsset {
  id: number;
  key: string;
  url: string;
  mime_type: string;
  storage_backend: string;
}

async function fetchArchiveExportImage(
  url: string,
  env: ServerEnv["Bindings"],
  exportS3Cfg: StoredStorageConfig,
  mediaByUrl: ReadonlyMap<string, ExportMediaAsset>,
  failedUrls: Set<string>,
): Promise<{ bytes: Uint8Array; mimeType: string } | null> {
  if (failedUrls.has(url)) return null;
  let bytes: Uint8Array | null = null;
  let mimeType = "image/png";
  const asset = mediaByUrl.get(url);
  if (asset) {
    const stored = await getStorageObject(env, exportS3Cfg, asset.key, asset.storage_backend);
    if (stored) {
      bytes = stored.bytes;
      mimeType = stored.contentType || asset.mime_type;
    }
  } else if (/^https?:\/\//i.test(url)) {
    try {
      const res = await fetchExternalImageSafely(url);
      if (res?.ok) {
        bytes = await readResponseBytesLimited(res, MAX_EXPORT_IMAGE_BYTES);
        mimeType = res.headers.get("content-type")?.split(";")[0]?.trim() || "image/png";
      } else {
        await res?.body?.cancel().catch(() => {});
      }
    } catch {
      // Skip unreachable or blocked external images cleanly
    }
  }
  if (!bytes || bytes.byteLength === 0) {
    failedUrls.add(url);
    return null;
  }
  return { bytes, mimeType };
}

export async function fetchImagesConcurrently(
  urlList: readonly string[],
  env: ServerEnv["Bindings"],
  exportS3Cfg: StoredStorageConfig,
  mediaByUrl: ReadonlyMap<string, ExportMediaAsset>,
  failedUrls: Set<string>,
  onImage: (entry: { url: string; bytes: Uint8Array; mimeType: string }) => Promise<void> | void,
): Promise<void> {
  if (urlList.length === 0) return;
  let cursor = 0;
  const workerCount = Math.min(EXPORT_FETCH_CONCURRENCY, urlList.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < urlList.length) {
        const currentUrl = urlList[cursor];
        cursor += 1;
        if (!currentUrl) continue;
        const fetched = await fetchArchiveExportImage(
          currentUrl,
          env,
          exportS3Cfg,
          mediaByUrl,
          failedUrls,
        );
        if (!fetched) continue;
        await onImage({ url: currentUrl, ...fetched });
      }
    }),
  );
}

export function rewriteExportUrls(text: string, localMap: ReadonlyMap<string, string>): string {
  if (!text || localMap.size === 0) return text;
  let next = text;
  for (const [oldUrl, relPath] of localMap) {
    if (oldUrl !== relPath && next.includes(oldUrl)) {
      next = next.split(oldUrl).join(relPath);
    }
  }
  return next;
}
