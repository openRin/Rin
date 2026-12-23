import { getAssetManifest, type WebAssetManifest } from "@openrin/web-host/asset-manifest";

const TEXT_ENCODER = new TextEncoder();
const hashCache = new WeakMap<object, Promise<string | null>>();

let manifestOverride: WebAssetManifest | null | undefined;

export class StaleWorkerAssetsError extends Error {
  readonly actualHash: string;
  readonly expectedHash: string;

  constructor(actualHash: string, expectedHash: string) {
    super(
      `Stale worker isolate asset manifest (have=${actualHash.slice(0, 12)}, want=${expectedHash.slice(0, 12)})`,
    );
    this.name = "StaleWorkerAssetsError";
    this.actualHash = actualHash;
    this.expectedHash = expectedHash;
  }
}

export function setWorkerAssetManifestOverrideForTest(
  manifest: WebAssetManifest | null | undefined,
): void {
  manifestOverride = manifest;
}

export async function computeAssetManifestHash(
  manifest: Pick<
    WebAssetManifest,
    | "mode"
    | "baseCss"
    | "themeCss"
    | "pluginCss"
    | "islandsEntry"
    | "enhancerEntry"
    | "islandsPreloads"
    | "enhancerPreloads"
  >,
): Promise<string | null> {
  if (manifest.mode !== "prod") return null;
  const urls = new Set<string>();
  const add = (value: unknown) => {
    if (typeof value !== "string") return;
    const trimmed = value.trim();
    if (trimmed) urls.add(trimmed);
  };
  add(manifest.baseCss);
  for (const url of Object.values(manifest.themeCss ?? {})) add(url);
  for (const url of Object.values(manifest.pluginCss ?? {})) add(url);
  add(manifest.islandsEntry);
  add(manifest.enhancerEntry);
  for (const url of manifest.islandsPreloads ?? []) add(url);
  for (const url of manifest.enhancerPreloads ?? []) add(url);
  if (urls.size === 0) return null;

  const joined = [...urls].sort().join("\n");
  const digest = await crypto.subtle.digest("SHA-256", TEXT_ENCODER.encode(joined));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function getWorkerAssetManifestHash(override?: WebAssetManifest): Promise<string | null> {
  if (override !== undefined) {
    return computeAssetManifestHash(override);
  }
  if (manifestOverride !== undefined) {
    return manifestOverride ? computeAssetManifestHash(manifestOverride) : Promise.resolve(null);
  }
  const active = getAssetManifest();
  let cached = hashCache.get(active);
  if (!cached) {
    cached = computeAssetManifestHash(active);
    hashCache.set(active, cached);
  }
  return cached;
}

export function retryMessageWithDelay(msg: Message<unknown>, delaySeconds: number): void {
  (msg.retry as (opts?: { delaySeconds?: number }) => void)({ delaySeconds });
}

export async function assertWorkerAssetsFresh(expectedHash?: string): Promise<void> {
  if (!expectedHash) return;
  const actualHash = await getWorkerAssetManifestHash();
  if (actualHash && actualHash !== expectedHash) {
    throw new StaleWorkerAssetsError(actualHash, expectedHash);
  }
}
