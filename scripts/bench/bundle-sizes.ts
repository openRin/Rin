import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import vue from "@vitejs/plugin-vue";
import { build as viteBuild } from "vite";
import type { BundleSizeEntry } from "./types.ts";

export interface ViteManifestEntry {
  readonly file: string;
  readonly isEntry?: boolean;
  readonly imports?: readonly string[];
  readonly dynamicImports?: readonly string[];
  readonly css?: readonly string[];
}

export interface PluginManifest {
  readonly id: string;
  readonly server?: string;
  readonly ssr?: string;
  readonly island?: string;
  readonly islands?: Record<string, string> | readonly string[];
  readonly admin?: string;
  readonly migrations?: string;
  readonly configSchema?: string;
  readonly styles?: string;
}

const EXTERNAL_PATTERNS: readonly RegExp[] = [
  /^@openrin\//,
  /^vue($|\/)/,
  /^vue-router($|\/)/,
  /^lucide($|-vue-next)/,
  /^cloudflare:/,
  /^node:/,
  /^bun:/,
];

export function collectCoreClientFiles(
  manifest: Record<string, ViteManifestEntry>,
  entryKeys: readonly string[],
  filter: "js" | "css" | "all" = "all",
): string[] {
  const visitedKeys = new Set<string>();
  const files = new Set<string>();

  const walk = (key: string) => {
    if (visitedKeys.has(key)) return;
    const entry = manifest[key];
    if (!entry) return;
    visitedKeys.add(key);

    const isCss = entry.file.endsWith(".css");
    if (filter === "all" || (filter === "css" ? isCss : !isCss)) {
      files.add(entry.file);
    }
    if (filter !== "js" && entry.css) {
      for (const cssFile of entry.css) files.add(cssFile);
    }
    if (entry.imports) {
      for (const imp of entry.imports) walk(imp);
    }
    // Intentionally ignore dynamicImports so lazy chunks stay excluded from core graphs.
  };

  for (const key of entryKeys) walk(key);
  return [...files].sort();
}

const CORE_CLIENT_STATIC_ENTRIES: readonly string[] = [
  "generated/enhancer.ts",
  "generated/islands-boot.ts",
  "generated/main.less",
  "generated/styles/theme-classic.less",
];

const LAZY_VENDOR_ROOT_RE = /(?:^|\/)prose-(?:mermaid|shiki|katex|katex-css)(?:[.-]|$)/;
const LAZY_VENDOR_PACKAGE_RE =
  /node_modules\/(?:mermaid|@mermaid-js|cytoscape|shiki|@shikijs|katex)\//;

function normalizeClientAssetPath(file: string): string {
  return file.replace(/\\/g, "/").replace(/^assets\//, "");
}

export function partitionClientAssets(
  manifest: Record<string, ViteManifestEntry>,
  assetFiles: readonly string[],
): { appFiles: string[]; lazyVendorFiles: string[] } {
  const coreStaticFiles = new Set<string>();
  const visitedCore = new Set<string>();
  const walkCore = (key: string) => {
    if (visitedCore.has(key)) return;
    const entry = manifest[key];
    if (!entry) return;
    visitedCore.add(key);
    coreStaticFiles.add(normalizeClientAssetPath(entry.file));
    if (entry.css) {
      for (const cssFile of entry.css) {
        coreStaticFiles.add(normalizeClientAssetPath(cssFile));
      }
    }
    if (entry.imports) {
      for (const imp of entry.imports) walkCore(imp);
    }
  };
  for (const entryKey of CORE_CLIENT_STATIC_ENTRIES) {
    walkCore(entryKey);
  }

  const lazyVendorSet = new Set<string>();
  const visitedLazy = new Set<string>();
  const queue: string[] = [];
  for (const [key, entry] of Object.entries(manifest)) {
    if (
      LAZY_VENDOR_ROOT_RE.test(key) ||
      LAZY_VENDOR_ROOT_RE.test(entry.file) ||
      LAZY_VENDOR_PACKAGE_RE.test(key)
    ) {
      queue.push(key);
    }
  }

  for (let i = 0; i < queue.length; i += 1) {
    const key = queue[i] as string;
    if (visitedLazy.has(key)) continue;
    const entry = manifest[key];
    if (!entry) continue;
    visitedLazy.add(key);

    const file = normalizeClientAssetPath(entry.file);
    // Keep shared core chunks in app and avoid traversing their unrelated dynamic imports.
    if (coreStaticFiles.has(file)) continue;

    lazyVendorSet.add(file);
    if (entry.css) {
      for (const cssFile of entry.css) {
        const normalized = normalizeClientAssetPath(cssFile);
        if (!coreStaticFiles.has(normalized)) {
          lazyVendorSet.add(normalized);
        }
      }
    }
    if (entry.imports) {
      for (const imp of entry.imports) queue.push(imp);
    }
    if (entry.dynamicImports) {
      for (const imp of entry.dynamicImports) queue.push(imp);
    }
  }

  const appFiles: string[] = [];
  const lazyVendorFiles: string[] = [];
  for (const asset of assetFiles) {
    if (lazyVendorSet.has(normalizeClientAssetPath(asset))) {
      lazyVendorFiles.push(asset);
    } else {
      appFiles.push(asset);
    }
  }

  return {
    appFiles: appFiles.sort(),
    lazyVendorFiles: lazyVendorFiles.sort(),
  };
}

export function parseAdminEntryAssets(html: string): string[] {
  const assets = new Set<string>();
  const re = /\b(?:src|href)=["']\/admin\/(assets\/[^"'?#]+)["']/g;
  for (let match = re.exec(html); match !== null; match = re.exec(html)) {
    const rel = match[1];
    if (rel && (rel.endsWith(".js") || rel.endsWith(".css"))) {
      assets.add(rel);
    }
  }
  return [...assets].sort();
}

function measureFiles(
  rootDir: string,
  relFiles: readonly string[],
  name: string,
  category: "core" | "plugin",
): BundleSizeEntry {
  let rawBytes = 0;
  let gzipBytes = 0;
  let files = 0;
  for (const rel of relFiles) {
    const full = resolve(rootDir, rel);
    if (!existsSync(full)) continue;
    const buf = readFileSync(full);
    rawBytes += buf.byteLength;
    gzipBytes += gzipSync(buf, { level: 9 }).byteLength;
    files += 1;
  }
  return { name, category, rawBytes, gzipBytes, files };
}

function listFilesRecursive(
  dir: string,
  exts: ReadonlySet<string>,
  excludePrefix?: string,
  baseDir = dir,
): string[] {
  if (!existsSync(dir)) return [];
  const results: string[] = [];
  for (const item of readdirSync(dir)) {
    const full = join(dir, item);
    const rel = relative(baseDir, full);
    if (excludePrefix && rel.startsWith(excludePrefix)) continue;
    const st = statSync(full);
    if (st.isDirectory()) {
      results.push(...listFilesRecursive(full, exts, excludePrefix, baseDir));
    } else if (exts.has(extname(full))) {
      results.push(rel);
    }
  }
  return results.sort();
}

function measureCoreBundles(rinRoot: string): BundleSizeEntry[] {
  const distDir = resolve(rinRoot, ".rin/dist");
  const webServerDir = resolve(distDir, "web/server");
  const webClientDir = resolve(distDir, "web/client");
  const adminDir = resolve(distDir, "admin");

  if (!existsSync(resolve(webServerDir, "index.js"))) {
    throw new Error("Missing .rin/dist/web/server/index.js — run `bun run build` first.");
  }

  const manifestPath = resolve(webClientDir, ".vite/manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Record<
    string,
    ViteManifestEntry
  >;
  const adminHtml = readFileSync(resolve(adminDir, "index.html"), "utf8");

  const workerExts = new Set([".js", ".mjs", ".wasm"]);
  const clientExts = new Set([".js", ".css"]);

  const coreJsFiles = collectCoreClientFiles(
    manifest,
    ["generated/enhancer.ts", "generated/islands-boot.ts"],
    "js",
  );
  const coreCssFiles = collectCoreClientFiles(
    manifest,
    ["generated/main.less", "generated/styles/theme-classic.less"],
    "css",
  );
  const classicCssFiles = collectCoreClientFiles(
    manifest,
    ["generated/styles/theme-classic.less"],
    "css",
  );

  const clientAssetFiles = listFilesRecursive(resolve(webClientDir, "assets"), clientExts);
  const { appFiles, lazyVendorFiles } = partitionClientAssets(manifest, clientAssetFiles);

  return [
    measureFiles(webServerDir, ["index.js"], "bundle/worker/entry", "core"),
    measureFiles(
      webServerDir,
      listFilesRecursive(webServerDir, workerExts),
      "bundle/worker/total",
      "core",
    ),
    measureFiles(webClientDir, coreJsFiles, "bundle/client/core-js", "core"),
    measureFiles(webClientDir, coreCssFiles, "bundle/client/core-css", "core"),
    measureFiles(resolve(webClientDir, "assets"), appFiles, "bundle/client/app", "core"),
    measureFiles(
      resolve(webClientDir, "assets"),
      lazyVendorFiles,
      "bundle/client/lazy-vendors",
      "core",
    ),
    measureFiles(resolve(webClientDir, "assets"), clientAssetFiles, "bundle/client/total", "core"),
    measureFiles(adminDir, parseAdminEntryAssets(adminHtml), "bundle/admin/entry", "core"),
    measureFiles(
      resolve(adminDir, "assets"),
      listFilesRecursive(resolve(adminDir, "assets"), clientExts),
      "bundle/admin/total",
      "core",
    ),
    measureFiles(webClientDir, classicCssFiles, "bundle/theme/classic-css", "core"),
  ];
}

function collectPluginInputs(pluginDir: string, manifest: PluginManifest): Record<string, string> {
  const inputs: Record<string, string> = {};
  const add = (key: string, rel?: string) => {
    if (!rel) return;
    const full = resolve(pluginDir, rel);
    if (existsSync(full)) inputs[key] = full;
  };
  add("server", manifest.server);
  add("ssr", manifest.ssr);
  add("island", manifest.island);
  if (Array.isArray(manifest.islands)) {
    for (let i = 0; i < manifest.islands.length; i += 1) {
      add(`island_${i}`, manifest.islands[i]);
    }
  } else if (manifest.islands && typeof manifest.islands === "object") {
    for (const [k, rel] of Object.entries(manifest.islands)) {
      add(`island_${k}`, rel);
    }
  }
  add("admin", manifest.admin);
  add("migrations", manifest.migrations);
  add("configSchema", manifest.configSchema);
  add("styles", manifest.styles);
  return inputs;
}

async function bundlePluginSize(pluginDir: string): Promise<BundleSizeEntry> {
  const manifest = JSON.parse(
    readFileSync(resolve(pluginDir, "rin.plugin.json"), "utf8"),
  ) as PluginManifest;
  const inputs = collectPluginInputs(pluginDir, manifest);
  const inputCount = Object.keys(inputs).length;
  if (inputCount === 0) {
    return {
      name: `plugin/${manifest.id}`,
      category: "plugin",
      rawBytes: 0,
      gzipBytes: 0,
      files: 0,
    };
  }

  const result = await viteBuild({
    root: pluginDir,
    configFile: false,
    logLevel: "silent",
    plugins: [vue()],
    build: {
      write: false,
      minify: true,
      emptyOutDir: false,
      cssCodeSplit: true,
      modulePreload: false, // Omits modulepreload dep lists; Vite 8/Rolldown still emits preload-helper for dynamic imports.
      rolldownOptions: {
        input: inputs,
        external: (id: string) => EXTERNAL_PATTERNS.some((re) => re.test(id)),
      },
    },
  });

  const outputs = Array.isArray(result) ? result : [result];
  let rawBytes = 0;
  let gzipBytes = 0;
  let files = 0;

  for (const out of outputs) {
    if (!("output" in out)) continue;
    for (const item of out.output) {
      const buf =
        item.type === "chunk"
          ? Buffer.from(item.code, "utf8")
          : typeof item.source === "string"
            ? Buffer.from(item.source, "utf8")
            : Buffer.from(item.source);
      rawBytes += buf.byteLength;
      gzipBytes += gzipSync(buf, { level: 9 }).byteLength;
      files += 1;
    }
  }

  return { name: `plugin/${manifest.id}`, category: "plugin", rawBytes, gzipBytes, files };
}

export async function measureAllBundles(rinRoot: string): Promise<BundleSizeEntry[]> {
  const core = measureCoreBundles(rinRoot);
  const pluginsRoot = resolve(rinRoot, "plugins");
  const pluginDirs = readdirSync(pluginsRoot)
    .map((name) => join(pluginsRoot, name))
    .filter((dir) => existsSync(join(dir, "rin.plugin.json")))
    .sort();

  const plugins: BundleSizeEntry[] = [];
  for (const dir of pluginDirs) {
    plugins.push(await bundlePluginSize(dir));
  }
  return [...core, ...plugins];
}
