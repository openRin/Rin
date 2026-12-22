/// <reference types="bun" />
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  BLOG_PACKAGE_DIRS,
  type BlogPackageDir,
  type PublishPackageJson,
} from "./blog-manifest.ts";

export function runOrThrow(cmd: string[], cwd: string): string {
  const proc = Bun.spawnSync(cmd, { cwd, stdout: "pipe", stderr: "pipe" });
  const stdout = proc.stdout.toString();
  const stderr = proc.stderr.toString();
  if (proc.exitCode !== 0) {
    throw new Error(
      `Command failed (${proc.exitCode}): ${cmd.join(" ")}\n${stdout}\n${stderr}`.trim(),
    );
  }
  return stdout;
}

function packAllBlogPackages(
  workspaceRoot: string,
  outDir: string,
): Record<BlogPackageDir, string> {
  mkdirSync(outDir, { recursive: true });
  const tarballs = {} as Record<BlogPackageDir, string>;
  for (const dir of BLOG_PACKAGE_DIRS) {
    const distDir = resolve(workspaceRoot, dir, "dist");
    const filename = runOrThrow(["npm", "pack", "--silent", "--pack-destination", outDir], distDir)
      .trim()
      .split(/\r?\n/)
      .pop()!;
    const fullPath = resolve(outDir, filename);
    const sizeKb = (statSync(fullPath).size / 1024).toFixed(1);
    console.log(`Packed ${filename} (${sizeKb} KiB)`);
    tarballs[dir] = fullPath;
  }
  return tarballs;
}

function assertExportsResolve(pkgRoot: string, pkg: PublishPackageJson): void {
  const raw = JSON.stringify(pkg);
  if (raw.includes("workspace:")) {
    throw new Error(`${pkg.name} dist/package.json still contains workspace: protocol`);
  }
  for (const [subpath, target] of Object.entries(pkg.exports)) {
    const paths = typeof target === "string" ? [target] : [target.types, target.default];
    for (const rel of paths) {
      const full = resolve(pkgRoot, rel);
      if (!existsSync(full)) {
        throw new Error(`${pkg.name} export "${subpath}" points to missing file: ${rel}`);
      }
    }
  }
  for (const [binName, rel] of Object.entries(pkg.bin ?? {})) {
    const full = resolve(pkgRoot, rel);
    if (!existsSync(full)) {
      throw new Error(`${pkg.name} bin "${binName}" points to missing file: ${rel}`);
    }
  }
}

function assertCssSideEffectsAndImports(pkgRoot: string, pkg: PublishPackageJson): void {
  const cssFiles = readdirSync(pkgRoot).filter((f) => f.endsWith(".css"));
  if (cssFiles.length === 0) return;
  if (pkg.sideEffects === false) {
    throw new Error(
      `${pkg.name} emits CSS (${cssFiles.join(", ")}) but dist/package.json has sideEffects: false`,
    );
  }
  const jsEntries = new Set<string>();
  for (const target of Object.values(pkg.exports)) {
    const rel = typeof target === "string" ? target : target.default;
    if (rel.endsWith(".js")) jsEntries.add(rel);
  }
  if (pkg.main?.endsWith(".js")) jsEntries.add(pkg.main);
  const entrySources = [...jsEntries]
    .map((rel) => resolve(pkgRoot, rel))
    .filter((full) => existsSync(full))
    .map((full) => readFileSync(full, "utf8"));
  for (const cssFile of cssFiles) {
    const imported = entrySources.some(
      (src) => src.includes(`import "./${cssFile}"`) || src.includes(`import './${cssFile}'`),
    );
    if (!imported) {
      throw new Error(
        `${pkg.name} emits ${cssFile} in dist/ but no JS entry imports "./${cssFile}"`,
      );
    }
  }
}

function assertNoSourceMaps(dir: string, pkgName: string): void {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      assertNoSourceMaps(full, pkgName);
    } else if (name.endsWith(".map")) {
      throw new Error(`${pkgName} tarball unexpectedly contains source map: ${full}`);
    }
  }
}

function linkExternalNodeModules(
  workspaceRoot: string,
  consumerNodeModules: string,
  packedOpenrinShortNames: Set<string>,
): void {
  const rootNm = resolve(workspaceRoot, "node_modules");
  const consumerOpenrin = join(consumerNodeModules, "@openrin");
  mkdirSync(consumerOpenrin, { recursive: true });

  for (const entry of readdirSync(rootNm)) {
    if (entry === "@openrin" || entry === ".bin") continue;
    const src = join(rootNm, entry);
    const dest = join(consumerNodeModules, entry);
    if (!existsSync(dest)) {
      symlinkSync(src, dest, "dir");
    }
  }
  const rootOpenrin = join(rootNm, "@openrin");
  if (existsSync(rootOpenrin)) {
    for (const entry of readdirSync(rootOpenrin)) {
      if (packedOpenrinShortNames.has(entry)) continue;
      const src = join(rootOpenrin, entry);
      const dest = join(consumerOpenrin, entry);
      if (!existsSync(dest)) {
        symlinkSync(src, dest, "dir");
      }
    }
  }
}

export function verifyPackedBlogPackages(workspaceRoot: string): void {
  const tmpRoot = mkdtempSync(join(tmpdir(), "openrin-blog-verify-"));
  try {
    const tarballs = packAllBlogPackages(workspaceRoot, join(tmpRoot, "tarballs"));
    const thinAppDir = join(tmpRoot, "thin-blog");
    const consumerNm = join(thinAppDir, "node_modules");
    const scopeDir = join(consumerNm, "@openrin");
    mkdirSync(scopeDir, { recursive: true });

    const packedShortNames = new Set<string>();
    let presetVersion: string | undefined;

    for (const dir of BLOG_PACKAGE_DIRS) {
      const distPkg = JSON.parse(
        readFileSync(resolve(workspaceRoot, dir, "dist/package.json"), "utf8"),
      ) as PublishPackageJson;
      const shortName = distPkg.name.replace(/^@openrin\//, "");
      packedShortNames.add(shortName);
      if (distPkg.name === "@openrin/preset-blog") presetVersion = distPkg.version;

      const pkgDest = join(scopeDir, shortName);
      mkdirSync(pkgDest, { recursive: true });
      runOrThrow(["tar", "-xzf", tarballs[dir], "--strip-components=1", "-C", pkgDest], tmpRoot);
      const pkg = JSON.parse(
        readFileSync(join(pkgDest, "package.json"), "utf8"),
      ) as PublishPackageJson;
      assertExportsResolve(pkgDest, pkg);
      assertCssSideEffectsAndImports(pkgDest, pkg);
      assertNoSourceMaps(pkgDest, pkg.name);
    }

    if (!presetVersion) {
      throw new Error("@openrin/preset-blog was not found in BLOG_PACKAGE_DIRS");
    }

    linkExternalNodeModules(workspaceRoot, consumerNm, packedShortNames);

    writeFileSync(
      join(thinAppDir, "package.json"),
      JSON.stringify(
        {
          name: "thin-blog-verify",
          private: true,
          type: "module",
          dependencies: { "@openrin/preset-blog": presetVersion },
        },
        null,
        2,
      ),
    );
    writeFileSync(
      join(thinAppDir, "rin.config.ts"),
      `import { defineBlogAppConfig } from "@openrin/preset-blog";\nexport default defineBlogAppConfig();\n`,
    );
    writeFileSync(
      join(thinAppDir, "wrangler.jsonc"),
      JSON.stringify(
        {
          name: "thin-blog-verify",
          compatibility_date: "2025-09-01",
          compatibility_flags: ["nodejs_compat"],
          d1_databases: [
            {
              binding: "DB",
              database_name: "rin",
              database_id: "00000000-0000-0000-0000-000000000000",
            },
          ],
          queues: {
            producers: [{ binding: "TASK_QUEUE", queue: "rin-tasks" }],
            consumers: [{ queue: "rin-tasks", max_batch_size: 1 }],
          },
        },
        null,
        2,
      ),
    );
    writeFileSync(
      join(thinAppDir, "tsconfig.json"),
      JSON.stringify(
        {
          compilerOptions: {
            target: "ESNext",
            module: "ESNext",
            moduleResolution: "bundler",
            strict: true,
            skipLibCheck: true,
            noEmit: true,
            types: ["node", "@cloudflare/workers-types"],
          },
          include: ["rin.config.ts", "verify-types.ts"],
        },
        null,
        2,
      ),
    );
    writeFileSync(
      join(thinAppDir, "verify-types.ts"),
      `import { BLOG_LOCKED_PLUGINS, BLOG_PLUGINS, defineBlogAppConfig } from "@openrin/preset-blog";
import { postDeploy, prepareConfig } from "@openrin/preset-blog/deploy-hooks";
import { hooks, queryParamCacheRoutes } from "@openrin/preset-blog/worker-hooks";

const cfg = defineBlogAppConfig();
if (!cfg.workerHooksModule || BLOG_PLUGINS.length !== 22 || BLOG_LOCKED_PLUGINS.length !== 5) {
  throw new Error("Invalid preset-blog config");
}
void [hooks, queryParamCacheRoutes, prepareConfig, postDeploy];
`,
    );

    runOrThrow(
      [resolve(workspaceRoot, "node_modules/.bin/tsc"), "--noEmit", "-p", "tsconfig.json"],
      thinAppDir,
    );
    runOrThrow(["bun", "node_modules/@openrin/preset-blog/bin/openrin.js", "build"], thinAppDir);

    const serverWrangler = join(thinAppDir, ".rin/dist/web/server/wrangler.json");
    const adminHtml = join(thinAppDir, ".rin/dist/web/client/admin/index.html");
    if (!existsSync(serverWrangler) || !existsSync(adminHtml)) {
      throw new Error("Thin blog app build did not emit expected server/admin artifacts");
    }
    console.log("Verified all 18 @openrin/* blog packages + thin blog app build!");
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
}
