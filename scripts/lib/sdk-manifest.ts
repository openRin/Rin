export const SDK_PACKAGE_DIRS = [
  "contracts",
  "plugin-kernel",
  "edge-core",
  "i18n",
  "markdown",
  "theme-sdk",
  "ui",
  "ssg",
] as const;
export type SdkPackageDir = (typeof SDK_PACKAGE_DIRS)[number];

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
  exports?: Record<string, string>;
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
      out[name] = `^${resolved}`;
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

  const rewrittenDeps = rewriteDependencies(source.dependencies, workspaceVersions);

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
    main: "./index.js",
    types: "./index.d.ts",
    exports: exportsOut,
    ...(rewrittenDeps ? { dependencies: rewrittenDeps } : {}),
    ...(source.peerDependencies ? { peerDependencies: source.peerDependencies } : {}),
    ...(source.peerDependenciesMeta ? { peerDependenciesMeta: source.peerDependenciesMeta } : {}),
    publishConfig: { access: "public" },
  };
}
