import type { WebAssetManifest } from "./lib/asset-manifest.ts";

declare global {
  const __RIN_ASSET_MANIFEST__: WebAssetManifest | undefined;
}
