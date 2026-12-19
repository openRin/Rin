/// <reference types="bun" />
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import vue from "@vitejs/plugin-vue";
import less from "less";
import { transform as minifyCss } from "lightningcss";
import { minifySync, type Plugin, build as viteBuild } from "vite";
import {
  BLOG_PACKAGE_DIRS,
  type BlogPackageDir,
  BUNDLED_BLOG_PACKAGE_DIRS,
  buildPublishManifest,
  copyPluginManifest,
  normalizeShortCommitSha,
  type PublishPackageJson,
  pruneUnreachableDts,
  type SourcePackageJson,
  syncPluginManifestVersion,
  VUE_BLOG_PACKAGE_DIRS,
} from "./lib/blog-manifest.ts";
import { runOrThrow, verifyPackedBlogPackages } from "./lib/blog-verify.ts";

const WORKSPACE_ROOT = resolve(import.meta.dir, "..");

function readSourcePkg(dir: BlogPackageDir): SourcePackageJson {
  return JSON.parse(
    readFileSync(resolve(WORKSPACE_ROOT, dir, "package.json"), "utf8"),
  ) as SourcePackageJson;
}

function loadWorkspaceVersions(): Record<string, string> {
  const versions: Record<string, string> = {};
  for (const dir of BLOG_PACKAGE_DIRS) {
    const pkg = readSourcePkg(dir);
    versions[pkg.name] = pkg.version;
  }
  return versions;
}

function resolveCommitSha(): string | null {
  const fromEnv =
    normalizeShortCommitSha(process.env.RIN_COMMIT_SHA) ??
    normalizeShortCommitSha(process.env.GITHUB_SHA);
  if (fromEnv) return fromEnv;
  try {
    const proc = Bun.spawnSync(["git", "rev-parse", "--short=7", "HEAD"], {
      cwd: WORKSPACE_ROOT,
      stdout: "pipe",
      stderr: "pipe",
    });
    if (proc.exitCode !== 0) return null;
    return normalizeShortCommitSha(proc.stdout.toString());
  } catch {
    return null;
  }
}

function runTscBuild(
  pkgDir: string,
  tsconfig: string,
  externalCode = false,
  emitDeclarationOnly = false,
): void {
  const args = ["bun", "x", "tsc"];
  if (externalCode) args.push("--runExternalCode");
  args.push("-p", tsconfig, "--sourceMap", "false", "--declarationMap", "false");
  if (emitDeclarationOnly) args.push("--emitDeclarationOnly");
  runOrThrow(args, pkgDir);
}

async function compileMinifiedLess(srcPath: string, destPath: string): Promise<void> {
  const raw = readFileSync(srcPath, "utf8");
  const rendered = await less.render(raw, { filename: srcPath, math: "parens-division" });
  const minified = minifyCss({
    filename: destPath.replace(/\.less$/, ".css"),
    code: Buffer.from(rendered.css),
    minify: true,
  });
  mkdirSync(dirname(destPath), { recursive: true });
  writeFileSync(destPath, minified.code);
}

function minifyInlineScriptsPlugin(): Plugin {
  const re = /compactInlineScript\(`([\s\S]*?)`\)/g;
  return {
    name: "openrin-minify-inline-scripts",
    transform(code, id) {
      if (!id.endsWith(".ts") || !code.includes("compactInlineScript(`")) return null;
      let changed = false;
      const out = code.replace(re, (full, body: string) => {
        if (body.includes("${")) return full;
        const result = minifySync("inline.js", body);
        if (result.errors.length > 0) return full;
        changed = true;
        return JSON.stringify(result.code.trim());
      });
      return changed ? { code: out, map: null } : null;
    },
  };
}

function normalizeDtsExtensions(dir: string): void {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      normalizeDtsExtensions(full);
    } else if (name.endsWith(".d.ts")) {
      const content = readFileSync(full, "utf8");
      const rewritten = content.replace(/(from\s+["']\.[^"']+)\.ts(["'])/g, "$1.js$2");
      if (rewritten !== content) writeFileSync(full, rewritten);
    }
  }
}

async function buildBundledBlogPackage(
  pkgDir: string,
  sourcePkg: SourcePackageJson,
  hasVue: boolean,
  dir: BlogPackageDir,
): Promise<void> {
  const entries: Record<string, string> = {};
  for (const target of Object.values(sourcePkg.exports ?? {})) {
    if (typeof target === "string" && (target.endsWith(".ts") || target.endsWith(".tsx"))) {
      const stem = target.replace(/^\.\/src\//, "").replace(/\.(ts|tsx)$/, "");
      entries[stem] = resolve(pkgDir, target);
    }
  }
  const distDir = resolve(pkgDir, "dist");
  const plugins: Plugin[] = [];
  if (hasVue) plugins.push(vue({ isProduction: true }));
  if (dir === "packages/theme-classic") plugins.push(minifyInlineScriptsPlugin());
  await viteBuild({
    root: pkgDir,
    mode: "production",
    configFile: false,
    logLevel: "warn",
    oxc: { jsx: { development: false, runtime: "automatic", importSource: "@openrin/jsx" } },
    plugins,
    css: {
      preprocessorMaxWorkers: 0,
      preprocessorOptions: { less: { math: "parens-division" } },
    },
    build: {
      outDir: distDir,
      emptyOutDir: true,
      sourcemap: false,
      lib: {
        entry: entries,
        formats: ["es"],
        fileName: (_format, entryName) => `${entryName}.js`,
      },
      rolldownOptions: {
        external: [/^vue/, /^lucide/, /^@openrin\//, /^node:/, /^cloudflare:/],
        output: {
          minify: true,
          comments: false,
        },
      },
    },
  });

  const cssFiles = readdirSync(distDir).filter((f) => f.endsWith(".css"));
  const primaryEntry = entries.admin ? "admin.js" : entries.index ? "index.js" : null;
  if (cssFiles.length > 0 && primaryEntry && existsSync(resolve(distDir, primaryEntry))) {
    const imports = cssFiles.map((f) => `import "./${f}";`).join("\n");
    const prev = readFileSync(resolve(distDir, primaryEntry), "utf8");
    writeFileSync(resolve(distDir, primaryEntry), `${imports}\n${prev}`);
  }

  runTscBuild(pkgDir, "tsconfig.build.json", hasVue, true);
  if (existsSync(resolve(pkgDir, "tsconfig.island.build.json"))) {
    runTscBuild(pkgDir, "tsconfig.island.build.json", false, true);
  }
  normalizeDtsExtensions(distDir);
  const stylesLess = resolve(pkgDir, "src/styles.less");
  if (existsSync(stylesLess)) {
    await compileMinifiedLess(stylesLess, resolve(distDir, "styles.less"));
  }
  if (dir === "packages/theme-classic") {
    await compileMinifiedLess(
      resolve(pkgDir, "src/styles/classic.less"),
      resolve(distDir, "styles/classic.less"),
    );
  }
  copyPluginManifest(pkgDir, distDir, sourcePkg.version);
}

async function buildAllBlogPackages(): Promise<void> {
  const prevNodeEnv = process.env.NODE_ENV;
  const prevViteUserNodeEnv = process.env.VITE_USER_NODE_ENV;
  process.env.NODE_ENV = "production";
  delete process.env.VITE_USER_NODE_ENV;
  try {
    const workspaceVersions = loadWorkspaceVersions();
    const commitSha = resolveCommitSha();
    const rootLicense = resolve(WORKSPACE_ROOT, "LICENSE");

    for (const dir of BLOG_PACKAGE_DIRS) {
      const pkgDir = resolve(WORKSPACE_ROOT, dir);
      const distDir = resolve(pkgDir, "dist");
      const sourcePkg = readSourcePkg(dir);
      rmSync(distDir, { recursive: true, force: true });

      if (BUNDLED_BLOG_PACKAGE_DIRS.has(dir)) {
        await buildBundledBlogPackage(pkgDir, sourcePkg, VUE_BLOG_PACKAGE_DIRS.has(dir), dir);
      } else {
        runTscBuild(pkgDir, "tsconfig.build.json");
        if (existsSync(resolve(pkgDir, "tsconfig.island.build.json"))) {
          runTscBuild(pkgDir, "tsconfig.island.build.json");
        }
        normalizeDtsExtensions(distDir);
        if (dir === "packages/preset-blog") {
          cpSync(resolve(pkgDir, "bin"), resolve(distDir, "bin"), { recursive: true });
          chmodSync(resolve(distDir, "bin/openrin.js"), 0o755);
        }
        copyPluginManifest(pkgDir, distDir, sourcePkg.version);
      }

      const publishPkg = buildPublishManifest(sourcePkg, workspaceVersions, { commitSha });
      pruneUnreachableDts(distDir, publishPkg);
      writeFileSync(resolve(distDir, "package.json"), `${JSON.stringify(publishPkg, null, 2)}\n`);
      if (existsSync(rootLicense)) cpSync(rootLicense, resolve(distDir, "LICENSE"));
      const pkgReadme = resolve(pkgDir, "README.md");
      if (existsSync(pkgReadme)) cpSync(pkgReadme, resolve(distDir, "README.md"));
      console.log(`Built ${publishPkg.name}@${publishPkg.version} -> ${dir}/dist`);
    }
  } finally {
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
    if (prevViteUserNodeEnv !== undefined) process.env.VITE_USER_NODE_ENV = prevViteUserNodeEnv;
  }
}

function setAllBlogVersions(nextVersion: string, sdkVersion?: string): void {
  if (!nextVersion || !/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(nextVersion)) {
    throw new Error(`Invalid semver version: "${nextVersion}"`);
  }
  const blogPkgNames = new Set(BLOG_PACKAGE_DIRS.map((dir) => readSourcePkg(dir).name));
  const rewriteSdkDeps = (map: Record<string, string> | undefined) => {
    if (!map || !sdkVersion) return;
    for (const key of Object.keys(map)) {
      if (key.startsWith("@openrin/") && !blogPkgNames.has(key)) {
        map[key] = sdkVersion;
      }
    }
  };

  const rootPkgPath = resolve(WORKSPACE_ROOT, "package.json");
  const rootPkg = JSON.parse(readFileSync(rootPkgPath, "utf8")) as Record<string, unknown>;
  rootPkg.version = nextVersion;
  rewriteSdkDeps(rootPkg.dependencies as Record<string, string> | undefined);
  rewriteSdkDeps(rootPkg.devDependencies as Record<string, string> | undefined);
  writeFileSync(rootPkgPath, `${JSON.stringify(rootPkg, null, 2)}\n`);

  let syncedManifests = 0;
  for (const dir of BLOG_PACKAGE_DIRS) {
    const pkgDir = resolve(WORKSPACE_ROOT, dir);
    const pkgPath = resolve(pkgDir, "package.json");
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as Record<string, unknown>;
    pkg.version = nextVersion;
    rewriteSdkDeps(pkg.dependencies as Record<string, string> | undefined);
    rewriteSdkDeps(pkg.devDependencies as Record<string, string> | undefined);
    writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);
    if (syncPluginManifestVersion(pkgDir, nextVersion)) syncedManifests++;
  }
  console.log(
    `Updated ${BLOG_PACKAGE_DIRS.length} blog packages, ${syncedManifests} plugin manifests + root package.json to v${nextVersion}${sdkVersion ? ` (SDK ${sdkVersion})` : ""}`,
  );
}

function isAlreadyPublished(name: string, version: string): boolean {
  const proc = Bun.spawnSync(["npm", "view", `${name}@${version}`, "version"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  return proc.exitCode === 0 && proc.stdout.toString().trim() === version;
}

async function publishAllBlogPackages(args: string[]): Promise<void> {
  const dryRun = args.includes("--dry-run");
  const skipBuild = args.includes("--skip-build");
  const skipExisting = args.includes("--skip-existing");
  const provenance = args.includes("--provenance");
  const tagIdx = args.indexOf("--tag");
  const distTag = tagIdx !== -1 && args[tagIdx + 1] ? args[tagIdx + 1]! : "latest";
  const extraIdx = args.indexOf("--extra-tags");
  const rawExtra = extraIdx !== -1 && args[extraIdx + 1] ? args[extraIdx + 1]! : "";
  const extraTags = new Set(
    rawExtra
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean),
  );
  if (distTag === "latest") extraTags.add("release");
  extraTags.delete(distTag);

  if (!skipBuild) {
    await buildAllBlogPackages();
    verifyPackedBlogPackages(WORKSPACE_ROOT);
  }

  for (const dir of BLOG_PACKAGE_DIRS) {
    const distDir = resolve(WORKSPACE_ROOT, dir, "dist");
    const pkg = JSON.parse(
      readFileSync(resolve(distDir, "package.json"), "utf8"),
    ) as PublishPackageJson;
    let publishedOrExists = false;
    let skippedExisting = false;

    if (skipExisting && isAlreadyPublished(pkg.name, pkg.version)) {
      console.log(`Skipping ${pkg.name}@${pkg.version} (already published)`);
      publishedOrExists = true;
      skippedExisting = true;
    } else {
      const cmd = ["npm", "publish", "--access", "public", "--tag", distTag];
      if (dryRun) cmd.push("--dry-run");
      if (provenance) cmd.push("--provenance");
      console.log(`Publishing ${pkg.name}@${pkg.version} (${cmd.join(" ")})...`);
      try {
        const out = runOrThrow(cmd, distDir);
        if (out.trim()) console.log(out.trim());
        publishedOrExists = true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (
          skipExisting &&
          (msg.includes("previously published versions") ||
            msg.includes("previously staged version"))
        ) {
          console.log(`Skipping ${pkg.name}@${pkg.version} (already published on registry)`);
          publishedOrExists = true;
          skippedExisting = true;
        } else {
          throw err;
        }
      }
    }

    const tagsToApply = skippedExisting ? [distTag, ...extraTags] : [...extraTags];
    if (publishedOrExists && tagsToApply.length > 0) {
      for (const tag of tagsToApply) {
        const tagCmd = ["npm", "dist-tag", "add", `${pkg.name}@${pkg.version}`, tag];
        if (dryRun) console.log(`[dry-run] ${tagCmd.join(" ")}`);
        else runOrThrow(tagCmd, distDir);
      }
    }
  }
}

const [command, ...rest] = process.argv.slice(2);
if (command === "version") {
  const sdkIdx = rest.indexOf("--sdk");
  const sdkVer = sdkIdx !== -1 ? rest[sdkIdx + 1] : undefined;
  setAllBlogVersions(rest[0] ?? "", sdkVer);
} else if (command === "build") {
  await buildAllBlogPackages();
} else if (command === "verify") {
  await buildAllBlogPackages();
  verifyPackedBlogPackages(WORKSPACE_ROOT);
} else if (command === "publish") {
  await publishAllBlogPackages(rest);
} else {
  console.error(
    "Usage: bun scripts/publish-blog.ts <version <semver> [--sdk <ver>]|build|verify|publish [--tag <tag>] [--extra-tags <csv>] [--dry-run] [--skip-build] [--skip-existing] [--provenance]>",
  );
  process.exit(1);
}
