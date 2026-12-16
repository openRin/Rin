import type { SsrNode } from "@openrin/theme-sdk";
import { jsx } from "@openrin/theme-sdk/jsx-runtime";
import type { IslandName } from "../ssr/island.tsx";

export interface WebAssetManifest {
  mode: "dev" | "prod";
  baseCss: string;
  themeCss: Record<string, string>;
  pluginCss?: Record<string, string>;
  islandsEntry: string;
  enhancerEntry: string;
  islandPreloads: Record<string, string[]>;
}

const DEV_MANIFEST: WebAssetManifest = {
  mode: "dev",
  baseCss: "http://localhost:5173/src/styles/main.less",
  themeCss: {
    classic: "http://localhost:5173/src/styles/theme-classic.less",
  },
  islandsEntry: "http://localhost:5173/src/client/islands-boot.ts",
  enhancerEntry: "http://localhost:5173/src/client/enhancer.ts",
  islandPreloads: {},
};

export function getAssetManifest(): WebAssetManifest {
  return typeof __RIN_ASSET_MANIFEST__ !== "undefined" ? __RIN_ASSET_MANIFEST__ : DEV_MANIFEST;
}

export function buildAssetNodes(
  manifest: WebAssetManifest,
  themeId: string,
  usedIslands: ReadonlySet<IslandName>,
  needsEnhancer: boolean,
  enabledModuleIds: readonly string[] = [],
): { headAssets: SsrNode; bodyEndAssets: SsrNode } {
  const headAssets: SsrNode[] = [];
  const scripts: SsrNode[] = [];
  if (manifest.mode === "dev") {
    headAssets.push(
      jsx("script", {
        type: "module",
        "data-cfasync": "false",
        src: "http://localhost:5173/@vite/client",
      }),
    );
  }
  headAssets.push(jsx("link", { rel: "stylesheet", href: manifest.baseCss }));
  const themeCss = manifest.themeCss[themeId];
  if (themeCss) headAssets.push(jsx("link", { rel: "stylesheet", href: themeCss }));
  for (const modId of enabledModuleIds) {
    const modCss = manifest.pluginCss?.[modId];
    if (modCss) headAssets.push(jsx("link", { rel: "stylesheet", href: modCss }));
  }

  if (needsEnhancer) {
    scripts.push(
      jsx("script", { type: "module", "data-cfasync": "false", src: manifest.enhancerEntry }),
    );
  }
  if (usedIslands.size > 0) {
    const preloads = new Set<string>();
    for (const name of usedIslands) {
      for (const url of manifest.islandPreloads[name] ?? []) preloads.add(url);
    }
    for (const href of preloads) headAssets.push(jsx("link", { rel: "modulepreload", href }));
    scripts.push(
      jsx("script", { type: "module", "data-cfasync": "false", src: manifest.islandsEntry }),
    );
  }
  return { headAssets, bodyEndAssets: scripts.length ? scripts : null };
}
