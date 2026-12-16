/// <reference types="bun" />
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { build, type InlineConfig, type Manifest } from "vite";
import type { Unstable_RawConfig } from "wrangler";
import type { WebAssetManifest } from "../src/lib/asset-manifest.ts";

export const webDir = resolve(import.meta.dir, "..");

export function createAssetManifest(manifest: Manifest): WebAssetManifest {
  function entry(key: string) {
    const chunk = manifest[key];
    if (!chunk) throw new Error(`Missing Vite manifest entry: ${key}`);
    return chunk;
  }

  const islandEntries: Record<string, string> = {
    Comments: "src/islands/comments.ts",
    FriendApply: "src/islands/friend-apply.ts",
    Search: "src/islands/search.ts",
  };
  const themeCss: Record<string, string> = {
    classic: `/${entry("src/styles/theme-classic.less").file}`,
  };
  const pluginCss: Record<string, string> = {};
  try {
    const pluginAssets = JSON.parse(
      readFileSync(resolve(webDir, "src/generated/plugin-assets.json"), "utf8"),
    ) as {
      themes?: Record<string, string>;
      modules?: Record<string, string>;
      islands?: Record<string, string>;
    };
    for (const [id, relPath] of Object.entries(pluginAssets.themes ?? {})) {
      themeCss[id] = `/${entry(relPath).file}`;
    }
    for (const [id, relPath] of Object.entries(pluginAssets.modules ?? {})) {
      pluginCss[id] = `/${entry(relPath).file}`;
    }
    for (const [name, relPath] of Object.entries(pluginAssets.islands ?? {})) {
      islandEntries[name] = relPath;
    }
  } catch {
    // No community plugin assets configured.
  }

  const boot = entry("src/client/islands-boot.ts");
  function preloads(name: string) {
    const files = new Set<string>();
    function visit(key: string) {
      const chunk = entry(key);
      const url = `/${chunk.file}`;
      if (files.has(url)) return;
      files.add(url);
      chunk.imports?.forEach(visit);
    }
    const islandKey = islandEntries[name];
    if (islandKey) visit(islandKey);
    boot.imports?.forEach(visit);
    return [...files];
  }

  const islandPreloads: Record<string, string[]> = {};
  for (const name of Object.keys(islandEntries)) {
    islandPreloads[name] = preloads(name);
  }

  return {
    mode: "prod",
    baseCss: `/${entry("src/styles/main.less").file}`,
    themeCss,
    pluginCss,
    islandsEntry: `/${boot.file}`,
    enhancerEntry: `/${entry("src/client/enhancer.ts").file}`,
    islandPreloads,
  };
}

export function workerConfig(prodManifest?: WebAssetManifest): InlineConfig {
  return {
    root: webDir,
    configFile: false,
    publicDir: false,
    define: prodManifest ? { __RIN_ASSET_MANIFEST__: JSON.stringify(prodManifest) } : {},
    ssr: {
      target: "webworker",
      noExternal: true,
      resolve: { conditions: ["workerd", "worker", "browser", "module", "import"] },
    },
    build: {
      ssr: resolve(webDir, "src/worker.ts"),
      outDir: resolve(webDir, "dist/server"),
      emptyOutDir: true,
      minify: true,
      target: "es2022",
      rollupOptions: {
        external: [/^cloudflare:/],
        output: {
          format: "es",
          // Vite otherwise inlines lazy handlers for a single webworker entry.
          codeSplitting: true,
          entryFileNames: "index.js",
          chunkFileNames: prodManifest ? "chunks/[name]-[hash].js" : "chunks/[name].js",
        },
      },
    },
  };
}

export async function writeWranglerConfig() {
  const rawText = await Bun.file(resolve(webDir, "../../wrangler.jsonc")).text();
  const { $schema: _schema, ...config } = Bun.JSONC.parse(rawText) as Unstable_RawConfig;
  for (const db of config.d1_databases ?? []) {
    db.migrations_dir = "../../../../packages/db/migrations";
  }
  const output = {
    ...config,
    main: "./index.js",
    no_bundle: true,
    rules: [{ type: "ESModule", globs: ["**/*.js"] }],
    assets: {
      directory: "../client",
      binding: "ASSETS",
      ...(config.assets?.run_worker_first !== undefined
        ? { run_worker_first: config.assets.run_worker_first }
        : {}),
    },
  } satisfies Unstable_RawConfig;
  await Bun.write(resolve(webDir, "dist/server/wrangler.json"), JSON.stringify(output, null, 2));
}

function printSizes() {
  for (const pattern of ["dist/server/index.js", "dist/server/chunks/*", "dist/client/assets/*"]) {
    let bytes = 0;
    for (const file of new Bun.Glob(pattern).scanSync(webDir)) {
      bytes += Bun.file(resolve(webDir, file)).size;
    }
    console.log(`${pattern}  ${(bytes / 1024).toFixed(1)} KiB`);
  }
}

if (import.meta.main) {
  process.chdir(webDir);
  await build({ configFile: resolve(webDir, "vite.client.config.ts") });
  const manifest: Manifest = await Bun.file("dist/client/.vite/manifest.json").json();
  await build(workerConfig(createAssetManifest(manifest)));
  await writeWranglerConfig();
  printSizes();
}
