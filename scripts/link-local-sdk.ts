/// <reference types="bun" />
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";

const RIN_ROOT = resolve(import.meta.dir, "..");
const TARBALL_DIR = resolve(RIN_ROOT, ".rin/local-sdk-tarballs");
const DEP_SECTIONS = ["dependencies", "devDependencies", "optionalDependencies"] as const;

function runOrThrow(cmd: string[], cwd: string, capture = false): string {
  const proc = Bun.spawnSync(cmd, {
    cwd,
    stdout: capture ? "pipe" : "inherit",
    stderr: capture ? "pipe" : "inherit",
  });
  const stdout = capture ? proc.stdout.toString() : "";
  const stderr = capture ? proc.stderr.toString() : "";
  if (proc.exitCode !== 0) {
    throw new Error(
      `Command failed (${proc.exitCode}): ${cmd.join(" ")}\n${stdout}\n${stderr}`.trim(),
    );
  }
  return stdout;
}

function collectWorkspacePackageJsons(): string[] {
  const files = [resolve(RIN_ROOT, "package.json")];
  for (const parent of ["packages", "plugins"]) {
    const dir = resolve(RIN_ROOT, parent);
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const pkgPath = resolve(dir, entry.name, "package.json");
      if (existsSync(pkgPath)) files.push(pkgPath);
    }
  }
  return files;
}

function restoreWorkspace(): void {
  const tracked = collectWorkspacePackageJsons()
    .map((p) => relative(RIN_ROOT, p))
    .concat("bun.lock");
  runOrThrow(["git", "checkout", "--", ...tracked], RIN_ROOT);
  rmSync(TARBALL_DIR, { recursive: true, force: true });
  console.log("Restored Rin manifests/lockfile and cleared .rin/local-sdk-tarballs.");
}

function listSdkPackageDirs(sdkDir: string): string[] {
  const packagesRoot = resolve(sdkDir, "packages");
  if (!existsSync(packagesRoot)) {
    throw new Error(`SDK packages directory not found: ${packagesRoot}`);
  }
  return readdirSync(packagesRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => resolve(packagesRoot, entry.name))
    .filter((dir) => existsSync(resolve(dir, "package.json")))
    .sort();
}

function packSdkTarballs(sdkDir: string, skipBuild: boolean): Map<string, string> {
  const pkgDirs = listSdkPackageDirs(sdkDir);
  const allBuilt = pkgDirs.every((dir) => existsSync(resolve(dir, "dist/package.json")));
  if (!skipBuild || !allBuilt) {
    console.log(`Building openRin/sdk from ${sdkDir}...`);
    runOrThrow(["bun", "install", "--frozen-lockfile"], sdkDir);
    runOrThrow(["bun", "run", "build"], sdkDir);
  } else {
    console.log(`Using prebuilt openRin/sdk dist outputs from ${sdkDir}.`);
  }

  rmSync(TARBALL_DIR, { recursive: true, force: true });
  mkdirSync(TARBALL_DIR, { recursive: true });

  const tarballs = new Map<string, string>();
  for (const pkgDir of pkgDirs) {
    const distDir = resolve(pkgDir, "dist");
    const distPkgPath = resolve(distDir, "package.json");
    if (!existsSync(distPkgPath)) throw new Error(`Missing built SDK manifest: ${distPkgPath}`);
    const distPkgRaw = readFileSync(distPkgPath, "utf8");
    if (distPkgRaw.includes("workspace:")) {
      throw new Error(`Built SDK manifest still contains workspace: protocol: ${distPkgPath}`);
    }
    const { name } = JSON.parse(distPkgRaw) as { name?: string };
    if (!name) throw new Error(`Missing package name in ${distPkgPath}`);
    const filename = runOrThrow(
      ["npm", "pack", "--silent", "--pack-destination", TARBALL_DIR],
      distDir,
      true,
    )
      .trim()
      .split(/\r?\n/)
      .pop();
    if (!filename) throw new Error(`npm pack returned no tarball filename for ${name}`);
    tarballs.set(name, resolve(TARBALL_DIR, filename));
  }
  console.log(`Packed ${tarballs.size} SDK tarballs into ${relative(RIN_ROOT, TARBALL_DIR)}.`);
  return tarballs;
}

function toFileSpec(fromPkgPath: string, tarballPath: string): string {
  const rel = relative(dirname(fromPkgPath), tarballPath).replace(/\\/g, "/");
  return `file:${rel}`;
}

function linkTarballs(tarballs: Map<string, string>): void {
  const rootPkgPath = resolve(RIN_ROOT, "package.json");
  const pkgPaths = collectWorkspacePackageJsons();

  for (const pkgPath of pkgPaths) {
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as Record<string, unknown>;
    let changed = false;

    for (const section of DEP_SECTIONS) {
      const deps = pkg[section] as Record<string, string> | undefined;
      if (!deps) continue;
      for (const name of Object.keys(deps)) {
        const tarball = tarballs.get(name);
        if (!tarball) continue;
        deps[name] = toFileSpec(pkgPath, tarball);
        changed = true;
      }
    }

    if (pkgPath === rootPkgPath) {
      const overrides = (pkg.overrides as Record<string, string> | undefined) ?? {};
      for (const [name, tarball] of tarballs) {
        overrides[name] = toFileSpec(rootPkgPath, tarball);
      }
      pkg.overrides = overrides;
      changed = true;
    }

    if (changed) {
      writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);
    }
  }

  console.log("Installing Rin workspace with local openRin/sdk tarballs...");
  runOrThrow(["bun", "install", "--no-cache"], RIN_ROOT);
  console.log("Linked openRin/sdk source tarballs successfully.");
}

const args = process.argv.slice(2);
if (args.includes("--restore")) {
  restoreWorkspace();
} else {
  const skipBuild = args.includes("--skip-build");
  const positional = args.find((arg) => !arg.startsWith("-"));
  const sdkDir = resolve(RIN_ROOT, positional ?? process.env.OPENRIN_LOCAL_SDK ?? "../sdk");
  const tarballs = packSdkTarballs(sdkDir, skipBuild);
  linkTarballs(tarballs);
}
