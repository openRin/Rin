import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export const BLOG_PACKAGE_DIRS = [
  "packages/blog-core",
  "packages/blog-admin",
  "packages/theme-classic",
  "plugins/entries",
  "plugins/media",
  "plugins/tags",
  "plugins/categories",
  "plugins/comments",
  "plugins/search",
  "plugins/moments",
  "plugins/friends",
  "plugins/analytics",
  "plugins/analytics-insights",
  "plugins/ai-summary",
  "plugins/importer",
  "plugins/r2-mirror",
  "plugins/revisions",
  "packages/preset-blog",
] as const;

export type BlogPackageDir = (typeof BLOG_PACKAGE_DIRS)[number];

export const VUE_BLOG_PACKAGE_DIRS = new Set<BlogPackageDir>([
  "packages/blog-admin",
  "plugins/entries",
  "plugins/media",
  "plugins/categories",
  "plugins/comments",
  "plugins/moments",
  "plugins/friends",
  "plugins/analytics",
  "plugins/analytics-insights",
  "plugins/ai-summary",
  "plugins/importer",
  "plugins/r2-mirror",
  "plugins/revisions",
]);

export const BUNDLED_BLOG_PACKAGE_DIRS = new Set<BlogPackageDir>([
  ...VUE_BLOG_PACKAGE_DIRS,
  "packages/theme-classic",
  "plugins/search",
  "plugins/tags",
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
  rinCommitSha?: string;
  publishConfig: { access: "public" };
}

const DEV_VERSION_RE = /(?:^|[-.])dev(?:$|[.-])/i;
const COMMIT_SHA_RE = /^[0-9a-f]{7,40}$/i;

export interface BuildPublishManifestOptions {
  commitSha?: string | null;
}

export function normalizeShortCommitSha(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed || !COMMIT_SHA_RE.test(trimmed)) return null;
  return trimmed.slice(0, 7).toLowerCase();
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
  options?: BuildPublishManifestOptions,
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
  const rinCommitSha =
    source.name === "@openrin/preset-blog" && DEV_VERSION_RE.test(source.version)
      ? normalizeShortCommitSha(options?.commitSha)
      : null;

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
    ...(rinCommitSha ? { rinCommitSha } : {}),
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

const DTS_REL_SPEC_RE =
  /(?:(?:from|import)\s*["'](\.[^"']+)["']|import\s*\(\s*["'](\.[^"']+)["']\s*\)|declare\s+module\s+["'](\.[^"']+)["']|\/\/\/\s*<reference\s+path=["'](\.[^"']+)["'])/g;

function isDtsFile(name: string): boolean {
  return (
    name.endsWith(".d.ts") ||
    name.endsWith(".d.vue.ts") ||
    name.endsWith(".d.mts") ||
    name.endsWith(".d.cts")
  );
}

function resolveDtsCandidate(fromFile: string, spec: string): string | null {
  const base = resolve(dirname(fromFile), spec);
  const candidates = [
    base,
    base.replace(/\.vue\.js$/, ".d.vue.ts"),
    base.replace(/\.vue$/, ".d.vue.ts"),
    base.replace(/\.vue$/, ".vue.d.ts"),
    base.replace(/\.(?:m?js|tsx?)$/, ".d.ts"),
    base.replace(/\.mjs$/, ".d.mts"),
    base.replace(/\.cjs$/, ".d.cts"),
    `${base}.d.ts`,
    `${base}.d.vue.ts`,
    join(base, "index.d.ts"),
  ];
  for (const candidate of candidates) {
    if (isDtsFile(candidate) && existsSync(candidate) && statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return null;
}

function collectDtsFiles(dir: string): string[] {
  const files: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      files.push(...collectDtsFiles(full));
    } else if (isDtsFile(name)) {
      files.push(full);
    }
  }
  return files;
}

function removeEmptyDirs(dir: string, rootDir: string): void {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      removeEmptyDirs(full, rootDir);
    }
  }
  if (dir !== rootDir && readdirSync(dir).length === 0) {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function pruneUnreachableDts(distDir: string, publishPkg: PublishPackageJson): number {
  const roots = new Set<string>();
  for (const target of Object.values(publishPkg.exports ?? {})) {
    const rel = typeof target === "string" ? (isDtsFile(target) ? target : null) : target.types;
    if (rel) {
      const full = resolve(distDir, rel);
      if (existsSync(full) && statSync(full).isFile()) roots.add(full);
    }
  }
  if (publishPkg.types) {
    const full = resolve(distDir, publishPkg.types);
    if (existsSync(full) && statSync(full).isFile()) roots.add(full);
  }
  if (roots.size === 0) return 0;

  const reachable = new Set<string>();
  const queue = [...roots];
  while (queue.length > 0) {
    const cur = queue.pop()!;
    if (reachable.has(cur)) continue;
    reachable.add(cur);
    const content = readFileSync(cur, "utf8");
    for (const match of content.matchAll(DTS_REL_SPEC_RE)) {
      const spec = match[1] ?? match[2] ?? match[3] ?? match[4];
      if (!spec) continue;
      const target = resolveDtsCandidate(cur, spec);
      if (target && !reachable.has(target)) {
        queue.push(target);
      }
    }
  }

  let removed = 0;
  for (const file of collectDtsFiles(distDir)) {
    if (!reachable.has(file)) {
      rmSync(file, { force: true });
      removed++;
    }
  }
  if (removed > 0) {
    removeEmptyDirs(distDir, distDir);
  }
  return removed;
}
