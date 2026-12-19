/// <reference types="bun" />
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

const RIN_ROOT = resolve(import.meta.dir, "..");
const SDK_REPO_URL = "https://github.com/openRin/sdk.git";
const DEFAULT_CLONE_DIR = ".rin/sdk-src";

export interface SdkExportSentinel {
  readonly pkg: string;
  readonly files: readonly string[];
  readonly symbol: string;
}

export const REQUIRED_SDK_SENTINELS: readonly SdkExportSentinel[] = [
  {
    pkg: "@openrin/core",
    files: ["index.js", "footer-html.js"],
    symbol: "renderSiteFooterHtml",
  },
  {
    pkg: "@openrin/ui",
    files: ["dom/blurhash.js", "dom.js"],
    symbol: "encodeImageFileBlurHash",
  },
  {
    pkg: "@openrin/admin-runtime",
    files: ["index.js"],
    symbol: "useTopbarPublicLink",
  },
  {
    pkg: "@openrin/plugin-oauth-oidc",
    files: ["server.js"],
    symbol: "oauthOidcServerPlugin",
  },
  {
    pkg: "@openrin/admin-ui",
    files: ["index.js"],
    symbol: "AdminPagination",
  },
  {
    pkg: "@openrin/ui",
    files: ["dom/lightbox.js", "dom.js"],
    symbol: "openLightbox",
  },
  {
    pkg: "@openrin/ui",
    files: ["styles/lightbox.less"],
    symbol: "rin-lightbox-svg-bg",
  },
  {
    pkg: "@openrin/web-host",
    files: ["client/prose-preview.js"],
    symbol: "enhanceProseContainer",
  },
  {
    pkg: "@openrin/cli",
    files: ["commands/build-web.js"],
    symbol: "rin-prose-preview",
  },
  {
    pkg: "@openrin/plugin-notifications",
    files: ["server.js"],
    symbol: "orderRecipientEmailChannels",
  },
  {
    pkg: "@openrin/cli",
    files: ["commands/build-admin.js"],
    symbol: "createAdminCodeSplittingGroups",
  },
  {
    pkg: "@openrin/admin-runtime",
    files: ["lib/resource-api.js"],
    symbol: "cachedGet",
  },
  {
    pkg: "@openrin/markdown",
    files: ["text.js"],
    symbol: "extractPlainText",
  },
  {
    pkg: "@openrin/server",
    files: ["routes/meta.js"],
    symbol: "createPublicMetaAppAsync",
  },
  {
    pkg: "@openrin/ui",
    files: ["styles/web.less"],
    symbol: "controls-web.less",
  },
  {
    pkg: "@openrin/ui",
    files: ["dom/table-viewer.js", "dom.js"],
    symbol: "enhanceProseTables",
  },
  {
    pkg: "@openrin/markdown",
    files: ["edge.js"],
    symbol: "sanitizeSvg",
  },
  {
    pkg: "@openrin/core",
    files: ["settings.js"],
    symbol: "publicSettings",
  },
  {
    pkg: "@openrin/ui",
    files: ["dom/lightbox-transform.js"],
    symbol: "applyRubberBand",
  },
  {
    pkg: "@openrin/plugin-notifications",
    files: ["server.js"],
    symbol: "getConfigSchema",
  },
];

export function hasRequiredSdkExports(
  rootDir = RIN_ROOT,
  sentinels: readonly SdkExportSentinel[] = REQUIRED_SDK_SENTINELS,
): boolean {
  for (const sentinel of sentinels) {
    const pkgDir = resolve(rootDir, "node_modules", sentinel.pkg);
    let found = false;
    for (const relFile of sentinel.files) {
      const filePath = resolve(pkgDir, relFile);
      if (!existsSync(filePath)) continue;
      if (readFileSync(filePath, "utf8").includes(sentinel.symbol)) {
        found = true;
        break;
      }
    }
    if (!found) return false;
  }
  return true;
}

export function resolveExistingSdkDir(
  rootDir = RIN_ROOT,
  env: Record<string, string | undefined> = process.env,
): string | null {
  const candidates = [
    env.OPENRIN_LOCAL_SDK ? resolve(rootDir, env.OPENRIN_LOCAL_SDK) : null,
    resolve(rootDir, "../sdk"),
    resolve(rootDir, DEFAULT_CLONE_DIR),
  ];
  for (const candidate of candidates) {
    if (candidate && existsSync(resolve(candidate, "packages"))) {
      return candidate;
    }
  }
  return null;
}

function runOrThrow(cmd: string[], cwd: string): void {
  const proc = Bun.spawnSync(cmd, { cwd, stdout: "inherit", stderr: "inherit" });
  if (proc.exitCode !== 0) {
    throw new Error(`Command failed (${proc.exitCode}): ${cmd.join(" ")}`);
  }
}

export function ensureSdkInstalled(rootDir = RIN_ROOT): void {
  if (hasRequiredSdkExports(rootDir)) return;

  console.log("[ensure-sdk] Linking openRin/sdk@main from source for main-branch build...");
  let sdkDir = resolveExistingSdkDir(rootDir);
  if (!sdkDir) {
    sdkDir = resolve(rootDir, DEFAULT_CLONE_DIR);
    mkdirSync(dirname(sdkDir), { recursive: true });
    runOrThrow(["git", "clone", "--depth", "1", "--branch", "main", SDK_REPO_URL, sdkDir], rootDir);
  }
  runOrThrow(["bun", "run", "scripts/link-local-sdk.ts", sdkDir], rootDir);
}

if (import.meta.main) {
  ensureSdkInstalled();
}
