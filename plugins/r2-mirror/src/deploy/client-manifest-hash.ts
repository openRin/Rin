import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { computeAssetManifestHash } from "../mirror/asset-fingerprint.ts";

interface ViteManifestChunk {
  file?: string;
  imports?: string[];
}

export async function readClientManifestAssetHash(clientDistDir: string): Promise<string | null> {
  const manifestPath = resolve(clientDistDir, ".vite/manifest.json");
  if (!existsSync(manifestPath)) return null;
  let manifest: Record<string, ViteManifestChunk>;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Record<string, ViteManifestChunk>;
  } catch {
    return null;
  }
  const baseChunk = manifest["generated/main.less"];
  const bootChunk = manifest["generated/islands-boot.ts"];
  const enhancerChunk = manifest["generated/enhancer.ts"];
  if (!baseChunk?.file || !bootChunk?.file || !enhancerChunk?.file) return null;

  const themeCss: Record<string, string> = {};
  const pluginCss: Record<string, string> = {};
  const pluginAssetsPath = resolve(clientDistDir, "../../generated/plugin-assets.json");
  if (existsSync(pluginAssetsPath)) {
    try {
      const pluginAssets = JSON.parse(readFileSync(pluginAssetsPath, "utf8")) as {
        themes?: Record<string, string>;
        modules?: Record<string, string>;
      };
      for (const [id, relPath] of Object.entries(pluginAssets.themes ?? {})) {
        const file = manifest[relPath]?.file;
        if (file) themeCss[id] = `/${file}`;
      }
      for (const [id, relPath] of Object.entries(pluginAssets.modules ?? {})) {
        const file = manifest[relPath]?.file;
        if (file) pluginCss[id] = `/${file}`;
      }
    } catch {
      // Ignore malformed plugin-assets.json and fall back to scanning manifest entries.
    }
  } else {
    for (const [key, chunk] of Object.entries(manifest)) {
      if (!chunk?.file) continue;
      const match = key.match(/^generated\/styles\/(theme|plugin)-(.+)\.less$/);
      if (!match) continue;
      if (match[1] === "theme") themeCss[match[2]!] = `/${chunk.file}`;
      else pluginCss[match[2]!] = `/${chunk.file}`;
    }
  }

  const collectStaticPreloads = (entryKey: string): string[] => {
    const files = new Set<string>();
    const visited = new Set<string>();
    const visit = (key: string) => {
      if (visited.has(key)) return;
      visited.add(key);
      const chunk = manifest[key];
      if (!chunk?.file) return;
      files.add(`/${chunk.file}`);
      for (const imp of chunk.imports ?? []) visit(imp);
    };
    visit(entryKey);
    return [...files];
  };

  return computeAssetManifestHash({
    mode: "prod",
    baseCss: `/${baseChunk.file}`,
    themeCss,
    pluginCss,
    islandsEntry: `/${bootChunk.file}`,
    enhancerEntry: `/${enhancerChunk.file}`,
    islandsPreloads: collectStaticPreloads("generated/islands-boot.ts"),
    enhancerPreloads: collectStaticPreloads("generated/enhancer.ts"),
  });
}
