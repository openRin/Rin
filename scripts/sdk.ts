/// <reference types="bun" />
import {
  cpSync,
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
import vue from "@vitejs/plugin-vue";
import { build as viteBuild } from "vite";
import {
  buildPublishManifest,
  type PublishPackageJson,
  SDK_PACKAGE_DIRS,
  type SdkPackageDir,
  type SourcePackageJson,
} from "./lib/sdk-manifest.ts";

const WORKSPACE_ROOT = resolve(import.meta.dir, "..");

function runOrThrow(cmd: string[], cwd: string): string {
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

function readSourcePkg(dir: SdkPackageDir): SourcePackageJson {
  const path = resolve(WORKSPACE_ROOT, "packages", dir, "package.json");
  return JSON.parse(readFileSync(path, "utf8")) as SourcePackageJson;
}

function loadWorkspaceVersions(): Record<string, string> {
  const versions: Record<string, string> = {};
  for (const dir of SDK_PACKAGE_DIRS) {
    const pkg = readSourcePkg(dir);
    versions[pkg.name] = pkg.version;
  }
  return versions;
}

function normalizeDtsExtensions(dir: string) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      normalizeDtsExtensions(full);
    } else if (name.endsWith(".d.ts")) {
      const content = readFileSync(full, "utf8");
      const rewritten = content.replace(/(from\s+["']\.[^"']+)\.ts(["'])/g, "$1.js$2");
      if (rewritten !== content) {
        writeFileSync(full, rewritten);
      }
    }
  }
}

async function buildUiPackage(pkgDir: string) {
  await viteBuild({
    root: pkgDir,
    configFile: false,
    logLevel: "warn",
    plugins: [vue()],
    build: {
      outDir: resolve(pkgDir, "dist"),
      emptyOutDir: true,
      lib: {
        entry: {
          index: resolve(pkgDir, "src/index.ts"),
          clipboard: resolve(pkgDir, "src/clipboard.ts"),
        },
        formats: ["es"],
        fileName: (_format, entryName) => `${entryName}.js`,
      },
      rollupOptions: {
        external: ["vue", "lucide-vue-next"],
      },
    },
  });

  runOrThrow(["bun", "x", "tsc", "--runExternalCode", "-p", "tsconfig.build.json"], pkgDir);
  normalizeDtsExtensions(resolve(pkgDir, "dist"));
  cpSync(resolve(pkgDir, "src/styles"), resolve(pkgDir, "dist/styles"), { recursive: true });
}

async function buildAllSdks() {
  const workspaceVersions = loadWorkspaceVersions();
  const rootLicense = resolve(WORKSPACE_ROOT, "LICENSE");

  for (const dir of SDK_PACKAGE_DIRS) {
    const pkgDir = resolve(WORKSPACE_ROOT, "packages", dir);
    const distDir = resolve(pkgDir, "dist");
    rmSync(distDir, { recursive: true, force: true });

    if (dir === "ui") {
      await buildUiPackage(pkgDir);
    } else {
      runOrThrow(["bun", "x", "tsc", "-p", "tsconfig.build.json"], pkgDir);
      if (dir === "ssg") {
        cpSync(resolve(pkgDir, "src/docs/styles"), resolve(distDir, "docs/styles"), {
          recursive: true,
        });
      }
    }

    const sourcePkg = readSourcePkg(dir);
    const publishPkg = buildPublishManifest(sourcePkg, workspaceVersions);
    writeFileSync(resolve(distDir, "package.json"), `${JSON.stringify(publishPkg, null, 2)}\n`);

    if (existsSync(rootLicense)) {
      cpSync(rootLicense, resolve(distDir, "LICENSE"));
    }
    const pkgReadme = resolve(pkgDir, "README.md");
    if (existsSync(pkgReadme)) {
      cpSync(pkgReadme, resolve(distDir, "README.md"));
    }
    console.log(`Built ${publishPkg.name}@${publishPkg.version} -> packages/${dir}/dist`);
  }
}

function packAllSdks(outDir: string): Record<SdkPackageDir, string> {
  mkdirSync(outDir, { recursive: true });
  const tarballs = {} as Record<SdkPackageDir, string>;
  for (const dir of SDK_PACKAGE_DIRS) {
    const distDir = resolve(WORKSPACE_ROOT, "packages", dir, "dist");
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

function linkExternalDeps(consumerNodeModules: string) {
  const rootNodeModules = resolve(WORKSPACE_ROOT, "node_modules");
  for (const dep of ["lucide", "lucide-vue-next", "vue", "marked", "less", "@types"]) {
    const src = resolve(rootNodeModules, dep);
    const dest = resolve(consumerNodeModules, dep);
    if (existsSync(src) && !existsSync(dest)) {
      symlinkSync(src, dest, "dir");
    }
  }
}

function assertExportsResolve(pkgRoot: string, pkg: PublishPackageJson) {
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
}

async function verifyAllSdks() {
  await buildAllSdks();
  const tmpRoot = mkdtempSync(join(tmpdir(), "openrin-sdk-verify-"));
  try {
    const tarballs = packAllSdks(join(tmpRoot, "tarballs"));
    const consumerDir = join(tmpRoot, "consumer");
    const scopeDir = join(consumerDir, "node_modules", "@openrin");
    mkdirSync(scopeDir, { recursive: true });
    linkExternalDeps(join(consumerDir, "node_modules"));

    for (const dir of SDK_PACKAGE_DIRS) {
      const pkgDest = join(scopeDir, dir);
      mkdirSync(pkgDest, { recursive: true });
      runOrThrow(["tar", "-xzf", tarballs[dir], "--strip-components=1", "-C", pkgDest], tmpRoot);
      const pkg = JSON.parse(
        readFileSync(join(pkgDest, "package.json"), "utf8"),
      ) as PublishPackageJson;
      assertExportsResolve(pkgDest, pkg);
    }

    writeFileSync(
      join(consumerDir, "tsconfig.json"),
      JSON.stringify(
        {
          compilerOptions: {
            target: "ESNext",
            module: "ESNext",
            moduleResolution: "bundler",
            strict: true,
            skipLibCheck: true,
            noEmit: true,
            jsx: "react-jsx",
            jsxImportSource: "@openrin/theme-sdk",
            types: ["node"],
          },
          include: ["check.tsx"],
        },
        null,
        2,
      ),
    );

    writeFileSync(
      join(consumerDir, "check.tsx"),
      `import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ThemeMetadata } from "@openrin/contracts/lite";
import { Router } from "@openrin/contracts/router";
import { v } from "@openrin/contracts";
import { createKernel } from "@openrin/plugin-kernel";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import { LiveEngineService } from "@openrin/edge-core/live";
import { ResourceRuntimeService } from "@openrin/edge-core/resources";
import { StaticEngineService } from "@openrin/edge-core/static";
import { createTranslator } from "@openrin/i18n";
import { buildLocalizedPath } from "@openrin/i18n/routing";
import { renderMarkdownEdgeFallback } from "@openrin/markdown";
import { renderMarkdownBrowser } from "@openrin/markdown/browser";
import { buildStaticSite } from "@openrin/ssg";
import { createDocsSite } from "@openrin/ssg/docs";
import { Column, defineTheme, renderHtmlDocument, Text } from "@openrin/theme-sdk";
import { RinButton, type RinDropdownMenuItem } from "@openrin/ui";
import { copyToClipboard } from "@openrin/ui/clipboard";

const meta: ThemeMetadata = {
  id: "verify-theme",
  name: "Verify",
  version: "1.0.0",
  description: "Verification theme",
  settingsSchema: [],
};

const StubPage = () => <Text>ok</Text>;

const theme = defineTheme({
  ...meta,
  Layout: ({ children }) => <Column>{children}</Column>,
  pages: {
    Home: StubPage,
    Entry: StubPage,
    Archive: StubPage,
    Tags: StubPage,
    TagDetail: StubPage,
    Moments: StubPage,
    Friends: StubPage,
    Search: StubPage,
    NotFound: StubPage,
  },
});

const serverPlugin = defineServerPlugin({
  id: "verify-mod",
  apply() {},
});
const kernel = createKernel();
if (!serverPlugin.id || !kernel) throw new Error("plugin-kernel failed");
const _edgeRefs = [new LiveEngineService(), new StaticEngineService(), new ResourceRuntimeService()];
if (_edgeRefs.length !== 3) throw new Error("edge-core failed");

const app = new Router();
app.get("/ping", (c) => c.json({ ok: true }));

const parsed = v.safeParse(v.object({ ok: v.boolean() }), { ok: true });
if (!parsed.success) throw new Error("validator failed");

const t = createTranslator("en");
const path = buildLocalizedPath("/archive", "zh-CN", "en");
const html = renderHtmlDocument(
  <Column gap={2}>
    <Text>{theme.name} {t("nav.home")} {path}</Text>
  </Column>,
);
if (!html.includes("Verify")) throw new Error("JSX render failed");

const res = await app.request("/ping");
if ((await res.json() as { ok: boolean }).ok !== true) throw new Error("Router failed");

const _uiRefs: [typeof RinButton, RinDropdownMenuItem["id"], typeof copyToClipboard] = [
  RinButton,
  "item",
  copyToClipboard,
];
void _uiRefs;

const mdEdge = renderMarkdownEdgeFallback("# Hello\\n\\n\`\`\`ts\\nconst a = 1;\\n\`\`\`");
if (!mdEdge.renderedHtml.includes("rin-code")) throw new Error("Markdown edge failed");
const mdBrowser = await renderMarkdownBrowser("# Hello");
if (!mdBrowser.renderedHtml.includes("Hello")) throw new Error("Markdown browser failed");

const ssgRoot = mkdtempSync(join(tmpdir(), "rin-sdk-ssg-"));
try {
  mkdirSync(join(ssgRoot, "docs/zh"), { recursive: true });
  writeFileSync(join(ssgRoot, "docs/zh/guide.md"), "# Guide\\n\\nHello SSG");
  const docsSite = createDocsSite({
    title: "Rin Verify",
    outDir: join(ssgRoot, "out"),
    base: "/docs/",
    defaultVersion: "v1",
    defaultLocale: "zh",
    versions: [
      {
        id: "v1",
        label: "v1",
        rootDir: join(ssgRoot, "docs"),
        landing: true,
        locales: [
          {
            id: "zh",
            label: "中文",
            dir: "zh",
            landing: {
              title: "Rin",
              tagline: "Test",
              actions: [{ text: "Start", link: "/guide" }],
              features: [{ title: "Edge", description: "Fast" }],
            },
          },
        ],
      },
    ],
  });
  const report = await buildStaticSite(docsSite);
  if (report.pageCount < 2) throw new Error("SSG pageCount too low");
  if (!existsSync(join(ssgRoot, "out/index.html"))) throw new Error("SSG missing index.html");
  if (!existsSync(join(ssgRoot, "out", report.styles[0]!.path))) throw new Error("SSG missing CSS");
  const htmlOut = readFileSync(join(ssgRoot, "out/index.html"), "utf8");
  if (!htmlOut.includes("/docs/assets/style.")) throw new Error("SSG base path failed");
} finally {
  rmSync(ssgRoot, { recursive: true, force: true });
}
console.log("Verified @openrin/* packed SDKs (types + runtime)");
`,
    );

    runOrThrow(
      ["bun", "x", "tsc", "--noEmit", "-p", join(consumerDir, "tsconfig.json")],
      consumerDir,
    );
    const runtimeOut = runOrThrow(["bun", join(consumerDir, "check.tsx")], consumerDir);
    console.log(runtimeOut.trim());
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
}

function isAlreadyPublished(name: string, version: string): boolean {
  const proc = Bun.spawnSync(["npm", "view", `${name}@${version}`, "version"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  return proc.exitCode === 0 && proc.stdout.toString().trim() === version;
}

async function publishAllSdks(args: string[]) {
  const dryRun = args.includes("--dry-run");
  const skipBuild = args.includes("--skip-build");
  const skipExisting = args.includes("--skip-existing");
  const provenance = args.includes("--provenance");
  const tagIdx = args.indexOf("--tag");
  const distTag = tagIdx !== -1 && args[tagIdx + 1] ? args[tagIdx + 1]! : "latest";

  if (!skipBuild) {
    await verifyAllSdks();
  }

  for (const dir of SDK_PACKAGE_DIRS) {
    const distDir = resolve(WORKSPACE_ROOT, "packages", dir, "dist");
    const pkg = JSON.parse(
      readFileSync(resolve(distDir, "package.json"), "utf8"),
    ) as PublishPackageJson;

    if (skipExisting && isAlreadyPublished(pkg.name, pkg.version)) {
      console.log(`Skipping ${pkg.name}@${pkg.version} (already published)`);
      continue;
    }

    const cmd = ["npm", "publish", "--access", "public", "--tag", distTag];
    if (dryRun) cmd.push("--dry-run");
    if (provenance) cmd.push("--provenance");

    console.log(`Publishing ${pkg.name}@${pkg.version} (${cmd.join(" ")})...`);
    try {
      const out = runOrThrow(cmd, distDir);
      if (out.trim()) console.log(out.trim());
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (
        skipExisting &&
        (msg.includes("previously published versions") || msg.includes("previously staged version"))
      ) {
        console.log(`Skipping ${pkg.name}@${pkg.version} (already published on registry)`);
        continue;
      }
      throw err;
    }
  }
}

const [command = "build", ...rest] = process.argv.slice(2);

switch (command) {
  case "build":
    await buildAllSdks();
    break;
  case "pack":
    await buildAllSdks();
    packAllSdks(resolve(WORKSPACE_ROOT, "dist/sdk-tarballs"));
    break;
  case "verify":
    await verifyAllSdks();
    break;
  case "publish":
    await publishAllSdks(rest);
    break;
  default:
    console.error(`Unknown sdk command: ${command}. Expected build | pack | verify | publish`);
    process.exit(1);
}
