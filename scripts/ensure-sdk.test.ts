import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hasRequiredSdkExports, resolveExistingSdkDir } from "./ensure-sdk.ts";

describe("ensure-sdk automatic source-SDK fallback (#613)", () => {
  test("detects required SDK exports in node_modules and returns false when missing", () => {
    const dir = mkdtempSync(join(tmpdir(), "rin-ensure-sdk-"));
    try {
      expect(hasRequiredSdkExports(dir)).toBe(false);

      const coreDir = join(dir, "node_modules/@openrin/core");
      mkdirSync(coreDir, { recursive: true });
      writeFileSync(join(coreDir, "index.js"), 'export * from "./cache.js";\n');
      expect(hasRequiredSdkExports(dir)).toBe(false);

      writeFileSync(
        join(coreDir, "footer-html.js"),
        "export function renderSiteFooterHtml(md) { return md; }\n",
      );
      expect(hasRequiredSdkExports(dir)).toBe(false);

      const uiDir = join(dir, "node_modules/@openrin/ui/dom");
      mkdirSync(uiDir, { recursive: true });
      writeFileSync(
        join(uiDir, "blurhash.js"),
        "export function encodeImageFileBlurHash() { return null; }\n",
      );
      expect(hasRequiredSdkExports(dir)).toBe(false);

      const adminRuntimeDir = join(dir, "node_modules/@openrin/admin-runtime");
      mkdirSync(adminRuntimeDir, { recursive: true });
      writeFileSync(
        join(adminRuntimeDir, "index.js"),
        "export function useTopbarPublicLink() {}\n",
      );
      expect(hasRequiredSdkExports(dir)).toBe(false);

      const oauthOidcDir = join(dir, "node_modules/@openrin/plugin-oauth-oidc");
      mkdirSync(oauthOidcDir, { recursive: true });
      writeFileSync(
        join(oauthOidcDir, "server.js"),
        "export const oauthOidcServerPlugin = { id: 'oauth-oidc' };\n",
      );
      expect(hasRequiredSdkExports(dir)).toBe(false);

      const adminUiDir = join(dir, "node_modules/@openrin/admin-ui");
      mkdirSync(adminUiDir, { recursive: true });
      writeFileSync(
        join(adminUiDir, "index.js"),
        "export { default as AdminPagination } from './AdminPagination.vue';\n",
      );
      expect(hasRequiredSdkExports(dir)).toBe(false);

      writeFileSync(join(uiDir, "lightbox.js"), "export function openLightbox() {}\n");
      expect(hasRequiredSdkExports(dir)).toBe(false);

      const uiStylesDir = join(dir, "node_modules/@openrin/ui/styles");
      mkdirSync(uiStylesDir, { recursive: true });
      writeFileSync(
        join(uiStylesDir, "lightbox.less"),
        ".rin-lightbox-img[data-svg='true'] { background: var(--rin-lightbox-svg-bg); }\n",
      );
      expect(hasRequiredSdkExports(dir)).toBe(false);

      const webHostClientDir = join(dir, "node_modules/@openrin/web-host/client");
      mkdirSync(webHostClientDir, { recursive: true });
      writeFileSync(
        join(webHostClientDir, "prose-preview.js"),
        "export async function enhanceProseContainer() {}\n",
      );
      expect(hasRequiredSdkExports(dir)).toBe(false);

      const cliCommandsDir = join(dir, "node_modules/@openrin/cli/commands");
      mkdirSync(cliCommandsDir, { recursive: true });
      writeFileSync(
        join(cliCommandsDir, "build-web.js"),
        'export const META_NAME = "rin-prose-preview";\n',
      );
      expect(hasRequiredSdkExports(dir)).toBe(false);

      const markdownDir = join(dir, "node_modules/@openrin/markdown");
      mkdirSync(markdownDir, { recursive: true });
      writeFileSync(join(markdownDir, "text.js"), "export function extractPlainText(html) {}\n");
      expect(hasRequiredSdkExports(dir)).toBe(false);

      const serverRoutesDir = join(dir, "node_modules/@openrin/server/routes");
      mkdirSync(serverRoutesDir, { recursive: true });
      writeFileSync(
        join(serverRoutesDir, "meta.js"),
        "export async function createPublicMetaAppAsync(options) {}\n",
      );
      expect(hasRequiredSdkExports(dir)).toBe(false);

      writeFileSync(join(uiStylesDir, "web.less"), '@import "./controls-web.less";\n');
      expect(hasRequiredSdkExports(dir)).toBe(false);

      const notifDir = join(dir, "node_modules/@openrin/plugin-notifications");
      mkdirSync(notifDir, { recursive: true });
      writeFileSync(
        join(notifDir, "server.js"),
        "export function orderRecipientEmailChannels() { return []; }\n",
      );
      expect(hasRequiredSdkExports(dir)).toBe(false);

      writeFileSync(
        join(cliCommandsDir, "build-admin.js"),
        "import { createAdminCodeSplittingGroups } from '../lib/admin-chunks.js';\n",
      );
      expect(hasRequiredSdkExports(dir)).toBe(false);

      const adminRuntimeLibDir = join(dir, "node_modules/@openrin/admin-runtime/lib");
      mkdirSync(adminRuntimeLibDir, { recursive: true });
      writeFileSync(
        join(adminRuntimeLibDir, "resource-api.js"),
        "export const adminResourceApi = { getAdminResourcesManifest: () => cachedGet() };\n",
      );
      expect(hasRequiredSdkExports(dir)).toBe(false);

      writeFileSync(join(uiDir, "table-viewer.js"), "export function enhanceProseTables() {}\n");
      expect(hasRequiredSdkExports(dir)).toBe(false);

      writeFileSync(
        join(markdownDir, "edge.js"),
        "export function sanitizeSvg(svg) { return svg; }\n",
      );
      expect(hasRequiredSdkExports(dir)).toBe(false);

      writeFileSync(
        join(coreDir, "settings.js"),
        "export function parseSiteSettingsRows(rows) { return { publicSettings: {} }; }\n",
      );
      expect(hasRequiredSdkExports(dir)).toBe(false);

      writeFileSync(
        join(uiDir, "lightbox-transform.js"),
        "export function applyRubberBand(value, min, max) { return value; }\n",
      );
      expect(hasRequiredSdkExports(dir)).toBe(false);

      writeFileSync(
        join(notifDir, "server.js"),
        "export function orderRecipientEmailChannels() { return []; }\nexport const cloudflareEmail = { getConfigSchema() { return []; } };\n",
      );
      expect(hasRequiredSdkExports(dir)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("resolves OPENRIN_LOCAL_SDK before fallback clone dir", () => {
    const dir = mkdtempSync(join(tmpdir(), "rin-ensure-sdk-src-"));
    try {
      const customSdk = join(dir, "custom-sdk");
      mkdirSync(join(customSdk, "packages"), { recursive: true });
      expect(resolveExistingSdkDir(dir, { OPENRIN_LOCAL_SDK: customSdk })).toBe(customSdk);

      const cloneSdk = join(dir, ".rin/sdk-src");
      mkdirSync(join(cloneSdk, "packages"), { recursive: true });
      expect(resolveExistingSdkDir(dir, {})).toBe(cloneSdk);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
