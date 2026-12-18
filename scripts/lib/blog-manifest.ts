import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

export const BLOG_PACKAGE_DIRS = [
  "packages/blog-core",
  "packages/blog-admin",
  "packages/theme-classic",
  "plugins/entries",
  "plugins/media",
  "plugins/tags",
  "plugins/comments",
  "plugins/search",
  "plugins/moments",
  "plugins/friends",
  "plugins/analytics",
  "plugins/analytics-insights",
  "plugins/ai-summary",
  "plugins/importer",
  "plugins/r2-mirror",
  "packages/preset-blog",
] as const;

export type BlogPackageDir = (typeof BLOG_PACKAGE_DIRS)[number];

export const VUE_BLOG_PACKAGE_DIRS = new Set<BlogPackageDir>([
  "packages/blog-admin",
  "plugins/entries",
  "plugins/media",
  "plugins/comments",
  "plugins/moments",
  "plugins/friends",
  "plugins/analytics",
  "plugins/analytics-insights",
  "plugins/ai-summary",
  "plugins/importer",
  "plugins/r2-mirror",
]);

export type PublishExportTarget = string | { types: string; default: string };

export interface SourcePackageJson {
  name: string;
  version: string;
  description?: string;
  sideEffects?: boolean | string[];
  type?: string;
  license?: string;
  repository?: unknown;
  homepage?: string;
  bugs?: unknown;
  keywords?: string[];
  main?: string;
  types?: string;
  exports?: Record<string, string>;
  bin?: Record<string, string>;
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, unknown>;
}

export interface PublishPackageJson {
  name: string;
  version: string;
  description?: string;
  sideEffects?: boolean | string[];
  type: string;
  license: string;
  repository?: unknown;
  homepage?: string;
  bugs?: unknown;
  keywords?: string[];
  main: string;
  types: string;
  exports: Record<string, PublishExportTarget>;
  bin?: Record<string, string>;
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, unknown>;
  publishConfig: { access: "public" };
}

export function rewriteExportTarget(srcTarget: string): PublishExportTarget {
  const clean = srcTarget.replace(/^\.\/src\//, "./");
  if (clean.endsWith(".ts") || clean.endsWith(".tsx")) {
    const stem = clean.replace(/\.(ts|tsx)$/, "");
    return {
      types: `${stem}.d.ts`,
      default: `${stem}.js`,
    };
  }
  return clean;
}

function rewriteBinMap(
  bin: Record<string, string> | undefined,
): Record<string, string> | undefined {
  if (!bin || Object.keys(bin).length === 0) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(bin)) {
    out[k] = v.replace(/^\.\/src\//, "./").replace(/\.(ts|tsx)$/, ".js");
  }
  return out;
}

export function rewriteDependencies(
  deps: Record<string, string> | undefined,
  workspaceVersions: Record<string, string>,
): Record<string, string> | undefined {
  if (!deps || Object.keys(deps).length === 0) return undefined;
  const out: Record<string, string> = {};
  for (const [name, spec] of Object.entries(deps)) {
    if (spec.startsWith("workspace:")) {
      const resolved = workspaceVersions[name];
      if (!resolved) {
        throw new Error(`Cannot resolve workspace dependency "${name}" (spec "${spec}")`);
      }
      out[name] = resolved;
    } else {
      out[name] = spec;
    }
  }
  return out;
}

export function buildPublishManifest(
  source: SourcePackageJson,
  workspaceVersions: Record<string, string>,
): PublishPackageJson {
  const exportsOut: Record<string, PublishExportTarget> = {};
  for (const [key, target] of Object.entries(source.exports ?? {})) {
    exportsOut[key] = rewriteExportTarget(target);
  }

  const primary = rewriteExportTarget(source.main ?? "./src/index.ts");
  const mainPath = typeof primary === "string" ? primary : primary.default;
  const typesPath = typeof primary === "string" ? primary : primary.types;

  const rewrittenDeps = rewriteDependencies(source.dependencies, workspaceVersions);
  const rewrittenBin = rewriteBinMap(source.bin);

  return {
    name: source.name,
    version: source.version,
    ...(source.description ? { description: source.description } : {}),
    ...(source.sideEffects !== undefined ? { sideEffects: source.sideEffects } : {}),
    type: source.type ?? "module",
    license: source.license ?? "MIT",
    ...(source.repository ? { repository: source.repository } : {}),
    ...(source.homepage ? { homepage: source.homepage } : {}),
    ...(source.bugs ? { bugs: source.bugs } : {}),
    ...(source.keywords ? { keywords: source.keywords } : {}),
    main: mainPath,
    types: typesPath,
    exports: exportsOut,
    ...(rewrittenBin ? { bin: rewrittenBin } : {}),
    ...(rewrittenDeps ? { dependencies: rewrittenDeps } : {}),
    ...(source.peerDependencies ? { peerDependencies: source.peerDependencies } : {}),
    ...(source.peerDependenciesMeta ? { peerDependenciesMeta: source.peerDependenciesMeta } : {}),
    publishConfig: { access: "public" },
  };
}

export function syncPluginManifestVersion(pkgDir: string, version: string): boolean {
  const manifestPath = resolve(pkgDir, "rin.plugin.json");
  if (!existsSync(manifestPath)) return false;
  const raw = readFileSync(manifestPath, "utf8");
  const versionPattern = /("version"\s*:\s*)"[^"]*"/;
  if (versionPattern.test(raw)) {
    writeFileSync(manifestPath, raw.replace(versionPattern, `$1${JSON.stringify(version)}`));
    return true;
  }
  const manifest = JSON.parse(raw) as Record<string, unknown>;
  manifest.version = version;
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  return true;
}

export function copyPluginManifest(pkgDir: string, distDir: string, version?: string): void {
  const manifestPath = resolve(pkgDir, "rin.plugin.json");
  if (!existsSync(manifestPath)) return;
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
  if (version) manifest.version = version;
  const rewriteRel = (v: unknown) =>
    typeof v === "string" ? v.replace(/^\.\/src\//, "./").replace(/\.(ts|tsx)$/, ".js") : v;

  const entryKeys = [
    "server",
    "admin",
    "ssr",
    "entry",
    "meta",
    "configSchema",
    "migrations",
    "styles",
  ] as const;

  for (const key of entryKeys) {
    if (key in manifest) manifest[key] = rewriteRel(manifest[key]);
  }
  if (manifest.islands && typeof manifest.islands === "object") {
    const islands: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(manifest.islands as Record<string, unknown>)) {
      islands[k] = rewriteRel(v);
    }
    manifest.islands = islands;
  }

  for (const key of entryKeys) {
    const val = manifest[key];
    if (typeof val === "string" && !existsSync(resolve(distDir, val))) {
      throw new Error(`Missing built plugin entrypoint "${key}": ${resolve(distDir, val)}`);
    }
  }
  if (manifest.islands && typeof manifest.islands === "object") {
    for (const [name, val] of Object.entries(manifest.islands as Record<string, unknown>)) {
      if (typeof val === "string" && !existsSync(resolve(distDir, val))) {
        throw new Error(`Missing built plugin island "${name}": ${resolve(distDir, val)}`);
      }
    }
  }

  writeFileSync(resolve(distDir, "rin.plugin.json"), `${JSON.stringify(manifest, null, 2)}\n`);
}
