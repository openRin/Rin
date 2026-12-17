import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { generateApiDispatchSource } from "../lib/aot-dispatch-codegen.ts";
import { extractTarGz, parsePluginSpecs, syncPlugins } from "../lib/plugins.ts";
import type { PluginCodegenEntry } from "../lib/plugins-codegen.ts";

function buildTarRecord(name: string, content: Uint8Array): Uint8Array {
  const header = new Uint8Array(512);
  const enc = new TextEncoder();
  header.set(enc.encode(name).subarray(0, 100), 0);
  header.set(enc.encode("0000644\0"), 100);
  header.set(enc.encode("0000000\0"), 108);
  header.set(enc.encode("0000000\0"), 116);
  header.set(enc.encode(`${content.length.toString(8).padStart(11, "0")}\0`), 124);
  header.set(enc.encode("00000000000\0"), 136);
  header.set(enc.encode("        "), 148);
  header[156] = 48; // '0' regular file
  header.set(enc.encode("ustar\0"), 257);
  header.set(enc.encode("00"), 263);

  let sum = 0;
  for (let i = 0; i < 512; i += 1) sum += header[i]!;
  header.set(enc.encode(`${sum.toString(8).padStart(6, "0")}\0 `), 148);

  const paddedLen = Math.ceil(content.length / 512) * 512;
  const out = new Uint8Array(512 + paddedLen);
  out.set(header, 0);
  out.set(content, 512);
  return out;
}

function buildTarGz(files: Record<string, string>): Uint8Array {
  const enc = new TextEncoder();
  const chunks = Object.entries(files).map(([name, body]) =>
    buildTarRecord(name, enc.encode(body)),
  );
  const eof = new Uint8Array(1024);
  const totalLen = chunks.reduce((acc, c) => acc + c.length, 0) + eof.length;
  const tar = new Uint8Array(totalLen);
  let offset = 0;
  for (const chunk of chunks) {
    tar.set(chunk, offset);
    offset += chunk.length;
  }
  tar.set(eof, offset);
  return Bun.gzipSync(tar);
}

describe("RIN_PLUGINS parser and sync", () => {
  test("parses all supported GitHub URL formats, comments, and local paths", () => {
    const specs = parsePluginSpecs(`
      # Community theme
      https://github.com/octo/rin-theme-zen#main
      https://github.com/octo/rin-mod-guestbook@v1.2.0,
      https://github.com/octo/rin-monorepo/tree/release/packages/theme-nord
      https://github.com/octo/rin-pinned/commit/deadbeef1234
      alice/rin-plugin#dev
      local:./fixtures/my-plugin
    `);

    expect(specs).toEqual([
      {
        kind: "github",
        raw: "https://github.com/octo/rin-theme-zen#main",
        owner: "octo",
        repo: "rin-theme-zen",
        ref: "main",
        subpath: undefined,
      },
      {
        kind: "github",
        raw: "https://github.com/octo/rin-mod-guestbook@v1.2.0",
        owner: "octo",
        repo: "rin-mod-guestbook",
        ref: "v1.2.0",
        subpath: undefined,
      },
      {
        kind: "github",
        raw: "https://github.com/octo/rin-monorepo/tree/release/packages/theme-nord",
        owner: "octo",
        repo: "rin-monorepo",
        ref: "release",
        subpath: "packages/theme-nord",
      },
      {
        kind: "github",
        raw: "https://github.com/octo/rin-pinned/commit/deadbeef1234",
        owner: "octo",
        repo: "rin-pinned",
        ref: "deadbeef1234",
        subpath: undefined,
      },
      {
        kind: "github",
        raw: "alice/rin-plugin#dev",
        owner: "alice",
        repo: "rin-plugin",
        ref: "dev",
        subpath: undefined,
      },
      {
        kind: "local",
        raw: "local:./fixtures/my-plugin",
        path: "./fixtures/my-plugin",
      },
    ]);

    expect(() => parsePluginSpecs("https://gitlab.com/a/b#main")).toThrow();
    expect(() => parsePluginSpecs("octo/repo/../../etc#main")).toThrow();
  });

  test("extractTarGz strips top-level folder and blocks path traversal", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rin-tar-test-"));
    try {
      const archive = buildTarGz({
        "repo-main/rin-plugin.json": '{"id":"demo"}',
        "repo-main/src/index.ts": "export default {};",
      });
      await extractTarGz(archive, dir);
      expect(readFileSync(join(dir, "rin-plugin.json"), "utf8")).toBe('{"id":"demo"}');
      expect(readFileSync(join(dir, "src/index.ts"), "utf8")).toBe("export default {};");

      const malicious = buildTarGz({
        "repo-main/../../escape.txt": "bad",
      });
      await expect(extractTarGz(malicious, dir)).rejects.toThrow("Unsafe tar entry path");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("syncPlugins generates theme + module registries and restores empty stubs", async () => {
    const ws = mkdtempSync(join(tmpdir(), "rin-sync-ws-"));
    try {
      mkdirSync(resolve(ws, "fixtures/demo-theme/src"), { recursive: true });
      await Bun.write(
        resolve(ws, "fixtures/demo-theme/rin-plugin.json"),
        JSON.stringify({
          manifestVersion: 2,
          id: "zen-nord",
          kind: "theme",
          name: "Zen Nord",
          entry: "./src/index.ts",
          meta: "./src/meta.ts",
          styles: "./src/styles.less",
        }),
      );
      await Bun.write(resolve(ws, "fixtures/demo-theme/src/index.ts"), "export default {};\n");
      await Bun.write(
        resolve(ws, "fixtures/demo-theme/src/meta.ts"),
        "export default { id: 'zen-nord' };\n",
      );
      await Bun.write(
        resolve(ws, "fixtures/demo-theme/src/styles.less"),
        "body { color: #111; }\n",
      );

      mkdirSync(resolve(ws, "fixtures/demo-mod/src"), { recursive: true });
      await Bun.write(
        resolve(ws, "fixtures/demo-mod/rin-plugin.json"),
        JSON.stringify({
          manifestVersion: 2,
          id: "guestbook",
          kind: "plugin",
          name: "Guestbook",
          description: "Visitor guestbook",
          server: "./src/server.ts",
          ssr: "./src/ssr.ts",
          admin: "./src/admin.ts",
          islands: { Form: "./src/island.ts" },
          styles: "./src/style.css",
          defaultEnabled: true,
        }),
      );
      await Bun.write(
        resolve(ws, "fixtures/demo-mod/src/server.ts"),
        "export default { id: 'guestbook', apply() {} };\n",
      );
      await Bun.write(
        resolve(ws, "fixtures/demo-mod/src/ssr.ts"),
        "export default { id: 'guestbook', apply() {} };\n",
      );
      await Bun.write(
        resolve(ws, "fixtures/demo-mod/src/admin.ts"),
        "export default { id: 'guestbook', apply() {} };\n",
      );
      await Bun.write(
        resolve(ws, "fixtures/demo-mod/src/island.ts"),
        "export default async function mount() {}\n",
      );
      await Bun.write(resolve(ws, "fixtures/demo-mod/src/style.css"), ".gb { padding: 4px; }\n");

      const synced = await syncPlugins({
        rawEnv: "local:./fixtures/demo-theme",
        forcedRawEnv: "local:./fixtures/demo-mod comments",
        workspaceRoot: ws,
      });
      expect(synced.themes).toEqual(["zen-nord"]);
      expect(synced.modules).toEqual(["guestbook"]);
      expect(synced.forcedModules).toEqual(["comments", "guestbook"]);

      const serverTs = readFileSync(
        resolve(ws, "apps/web/src/generated/server-plugins.ts"),
        "utf8",
      );
      expect(serverTs).toContain('"guestbook"');
      expect(serverTs).toContain("locked: true");
      expect(serverTs).toContain('FORCED_MODULE_IDS: readonly string[] = ["comments","guestbook"]');

      const ssrTs = readFileSync(resolve(ws, "apps/web/src/generated/ssr-plugins.ts"), "utf8");
      expect(ssrTs).toContain('"zen-nord"');
      expect(ssrTs).toContain('"guestbook"');

      const islandsTs = readFileSync(resolve(ws, "apps/web/src/generated/islands.ts"), "utf8");
      expect(islandsTs).toContain('"guestbook:Form"');

      const adminGeneratedTs = readFileSync(
        resolve(ws, "apps/admin/src/generated/plugins.ts"),
        "utf8",
      );
      expect(adminGeneratedTs).toContain("BUNDLED_ADMIN_PLUGINS");
      expect(adminGeneratedTs).toContain('"guestbook"');

      const apiDispatchTs = readFileSync(
        resolve(ws, "apps/web/src/generated/api-dispatch.ts"),
        "utf8",
      );
      expect(apiDispatchTs).toContain(
        'API_ALWAYS_ACTIVE_PLUGIN_IDS: readonly string[] = ["guestbook"]',
      );
      expect(apiDispatchTs).toContain('API_CRON_PLUGIN_IDS: readonly string[] = ["guestbook"]');
      expect(apiDispatchTs).toContain('API_QUEUE_PLUGIN_IDS: readonly string[] = ["guestbook"]');
      expect(apiDispatchTs).toContain('const ROUTE_IDS_0: readonly string[] = ["guestbook"];');

      const assetsJson = JSON.parse(
        readFileSync(resolve(ws, "apps/web/src/generated/plugin-assets.json"), "utf8"),
      ) as {
        themes: Record<string, string>;
        modules: Record<string, string>;
        islands: Record<string, string>;
      };
      expect(assetsJson.themes["zen-nord"]).toBe("src/generated/styles/theme-zen-nord.less");
      expect(assetsJson.modules.guestbook).toBe("src/generated/styles/plugin-guestbook.css");
      expect(assetsJson.islands["guestbook:Form"]).toBeDefined();
      expect(existsSync(resolve(ws, "apps/web/src/generated/styles/theme-zen-nord.less"))).toBe(
        true,
      );

      // Reserved built-in ID collision must fail
      await Bun.write(
        resolve(ws, "fixtures/demo-theme/rin-plugin.json"),
        JSON.stringify({
          manifestVersion: 2,
          id: "classic",
          kind: "theme",
          name: "Classic Override",
          entry: "./src/index.ts",
        }),
      );
      await expect(
        syncPlugins({ rawEnv: "local:./fixtures/demo-theme", workspaceRoot: ws }),
      ).rejects.toThrow("Duplicate or reserved theme id");

      // Empty env restores clean stub
      const empty = await syncPlugins({ rawEnv: "", forcedRawEnv: "", workspaceRoot: ws });
      expect(empty).toEqual({ themes: [], modules: [], forcedModules: [] });
      expect(existsSync(resolve(ws, "apps/web/src/generated/styles"))).toBe(false);
    } finally {
      rmSync(ws, { recursive: true, force: true });
    }
  });

  test("syncPlugins resolves RIN_BUILTIN_PLUGINS (default 15, opt-in builtin:db-migrator, partial subset, and empty string)", async () => {
    const repoRoot = resolve(import.meta.dir, "../..");
    const ws = mkdtempSync(join(tmpdir(), "rin-builtin-sync-test-"));
    try {
      mkdirSync(resolve(ws, "apps/web/src/generated"), { recursive: true });
      mkdirSync(resolve(ws, "apps/admin/src/generated"), { recursive: true });
      // Symlink workspace plugins/ into temp workspace
      const { symlinkSync } = await import("node:fs");
      symlinkSync(resolve(repoRoot, "plugins"), resolve(ws, "plugins"));

      const allRes = await syncPlugins({ rawEnv: "", workspaceRoot: ws });
      expect(allRes.modules.length).toBe(20);
      expect(allRes.modules).toContain("admin-console");
      expect(allRes.modules).toContain("auth");
      expect(allRes.modules).toContain("turnstile");
      expect(allRes.modules).toContain("oauth-github");
      expect(allRes.modules).toContain("entries");
      expect(allRes.modules).toContain("notifications");
      expect(allRes.modules).toContain("modules");
      expect(allRes.modules).not.toContain("db-migrator");
      expect(allRes.modules).toContain("mcp");

      const optInRes = await syncPlugins({ rawEnv: "builtin:db-migrator", workspaceRoot: ws });
      expect(optInRes.modules.length).toBe(21);
      expect(optInRes.modules).toContain("db-migrator");

      // Verify i18n metadata from rin-plugin.json propagates into generated server & ssr outputs
      const serverCode = readFileSync(
        resolve(ws, "apps/web/src/generated/server-plugins.ts"),
        "utf8",
      );
      expect(serverCode).toContain('"zh-CN":{"name":"身份认证与用户"');
      const ssrCode = readFileSync(resolve(ws, "apps/web/src/generated/ssr-plugins.ts"), "utf8");
      expect(ssrCode).toBeDefined();

      const subsetRes = await syncPlugins({
        rawEnv: "",
        builtinRawEnv: "auth,entries,media,renderer-jsx,themes",
        workspaceRoot: ws,
      });
      expect(subsetRes.modules).toEqual(["auth", "entries", "media", "renderer-jsx", "themes"]);

      const noneRes = await syncPlugins({
        rawEnv: "",
        builtinRawEnv: "",
        workspaceRoot: ws,
      });
      expect(noneRes.modules).toEqual([]);
    } finally {
      rmSync(ws, { recursive: true, force: true });
    }
  });

  test("generateApiDispatchSource handles plugins without serverCapabilities, wildcards, and multi-segment publicReadRoutes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rin-aot-codegen-test-"));
    try {
      const legacyEntry: PluginCodegenEntry = {
        manifest: {
          manifestVersion: 2,
          id: "demo-mode",
          kind: "plugin",
          name: "Demo Mode",
          description: "",
          version: "2.0.0",
          author: "openRin",
          defaultEnabled: true,
          locked: true,
        },
        serverImport: "./demo/index.ts",
        islandImports: [],
        forced: true,
        community: true,
      };
      const legacyCode = generateApiDispatchSource([legacyEntry]);
      const legacyPath = resolve(dir, "legacy-dispatch.ts");
      await Bun.write(legacyPath, legacyCode);
      const legacyMod = (await import(legacyPath)) as {
        resolveRoutePluginIds: (path: string) => readonly string[];
        API_CRON_PLUGIN_IDS: readonly string[];
        API_QUEUE_PLUGIN_IDS: readonly string[];
        API_ALWAYS_ACTIVE_PLUGIN_IDS: readonly string[];
      };
      expect(legacyMod.resolveRoutePluginIds("/api/v1/plugins/demo-mode/seed")).toEqual([
        "demo-mode",
      ]);
      expect(legacyMod.resolveRoutePluginIds("/api/v1/users")).toEqual(["demo-mode"]);
      expect(legacyMod.API_CRON_PLUGIN_IDS).toEqual(["demo-mode"]);
      expect(legacyMod.API_QUEUE_PLUGIN_IDS).toEqual(["demo-mode"]);
      expect(legacyMod.API_ALWAYS_ACTIVE_PLUGIN_IDS).toEqual(["demo-mode"]);

      const explicitEntry: PluginCodegenEntry = {
        manifest: {
          manifestVersion: 2,
          id: "demo-mode",
          kind: "plugin",
          name: "Demo Mode",
          description: "",
          version: "2.0.0",
          author: "openRin",
          defaultEnabled: true,
          locked: true,
          serverCapabilities: {
            routes: ["*"],
            services: ["cron", "email"],
            publicReadRoutes: ["/v1/plugins/demo-mode/info"],
          },
        },
        serverImport: "./demo/index.ts",
        islandImports: [],
        forced: true,
        community: true,
      };
      const explicitCode = generateApiDispatchSource([explicitEntry]);
      const explicitPath = resolve(dir, "explicit-dispatch.ts");
      await Bun.write(explicitPath, explicitCode);
      const explicitMod = (await import(explicitPath)) as {
        resolveRoutePluginIds: (path: string) => readonly string[];
        isPublicReadPath: (path: string) => boolean;
        API_CRON_PLUGIN_IDS: readonly string[];
        API_EMAIL_PLUGIN_IDS: readonly string[];
        API_ALWAYS_ACTIVE_PLUGIN_IDS: readonly string[];
      };
      expect(explicitMod.resolveRoutePluginIds("/api/v1/plugins/demo-mode/info")).toEqual([
        "demo-mode",
      ]);
      expect(explicitMod.resolveRoutePluginIds("/api/v1/users")).toEqual(["demo-mode"]);
      expect(explicitMod.API_CRON_PLUGIN_IDS).toEqual(["demo-mode"]);
      expect(explicitMod.API_EMAIL_PLUGIN_IDS).toEqual(["demo-mode"]);
      expect(explicitMod.API_ALWAYS_ACTIVE_PLUGIN_IDS).toEqual([]);
      expect(explicitMod.isPublicReadPath("/api/v1/plugins/demo-mode/info")).toBe(true);
      expect(explicitMod.isPublicReadPath("/v1/plugins/demo-mode/info/")).toBe(true);
      expect(explicitMod.isPublicReadPath("/api/v1/plugins/demo-mode/seed")).toBe(false);

      const makePlugin = (id: string, routes: string[]): PluginCodegenEntry => ({
        manifest: {
          manifestVersion: 2,
          id,
          kind: "plugin",
          name: id,
          description: "",
          version: "1.0.0",
          author: "openRin",
          defaultEnabled: true,
          locked: false,
          serverCapabilities: { routes },
        },
        serverImport: `./${id}.ts`,
        islandImports: [],
        forced: false,
        community: false,
      });
      const mergeCode = generateApiDispatchSource([
        makePlugin("entries", ["/v1/entries/featured", "/v1/entries/:slug/meta"]),
        makePlugin("comments", ["/v1/entries/:id/comments"]),
      ]);
      const mergePath = resolve(dir, "merge-dispatch.ts");
      await Bun.write(mergePath, mergeCode);
      const mergeMod = (await import(mergePath)) as {
        resolveRoutePluginIds: (path: string) => readonly string[];
      };
      expect(mergeMod.resolveRoutePluginIds("/api/v1/entries/hello/meta")).toEqual(["entries"]);
      expect(mergeMod.resolveRoutePluginIds("/api/v1/entries/123/comments")).toEqual(["comments"]);
      expect(mergeMod.resolveRoutePluginIds("/api/v1/entries/featured/comments")).toEqual([
        "comments",
        "entries",
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("extractTarGz blocks leading ../ traversal before top-level strip", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rin-tar-dotdot-"));
    try {
      const evil = buildTarGz({ "../escape.txt": "pwned" });
      await expect(extractTarGz(evil, dir)).rejects.toThrow("Unsafe tar entry path");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("syncPlugins resolves RIN_PROFILE=status without blog plugins and rejects unknown profile", async () => {
    const { PLUGIN_PROFILES } = await import("../lib/plugins.ts");
    const ws = mkdtempSync(join(tmpdir(), "rin-profile-ws-"));
    try {
      mkdirSync(resolve(ws, "apps/web/src"), { recursive: true });
      mkdirSync(resolve(ws, "apps/admin/src"), { recursive: true });
      for (const id of [...PLUGIN_PROFILES.blog, ...PLUGIN_PROFILES.status]) {
        const dir = resolve(ws, "plugins", id, "src");
        if (existsSync(dir)) continue;
        mkdirSync(dir, { recursive: true });
        await Bun.write(
          resolve(ws, "plugins", id, "rin-plugin.json"),
          JSON.stringify({
            manifestVersion: 2,
            id,
            kind: "plugin",
            name: id,
            server: "./src/server.ts",
            defaultEnabled: true,
          }),
        );
        await Bun.write(resolve(dir, "server.ts"), `export default { id: "${id}", apply() {} };\n`);
      }

      const statusRes = await syncPlugins({
        rawEnv: "",
        profile: "status",
        workspaceRoot: ws,
      });
      expect(statusRes.modules).toEqual([...PLUGIN_PROFILES.status]);
      expect(statusRes.modules).not.toContain("entries");
      expect(statusRes.modules).not.toContain("comments");
      expect(statusRes.modules).not.toContain("tags");
      expect(statusRes.modules).toContain("monitors");
      expect(statusRes.modules).toContain("incidents");
      expect(statusRes.modules).toContain("status-page");
      expect(statusRes.modules).toContain("notifications");
      expect(statusRes.modules).toContain("themes");

      const blogRes = await syncPlugins({
        rawEnv: "",
        profile: "blog",
        workspaceRoot: ws,
      });
      expect(blogRes.modules).toEqual([...PLUGIN_PROFILES.blog]);

      await expect(
        syncPlugins({
          rawEnv: "",
          profile: "nonexistent",
          workspaceRoot: ws,
        }),
      ).rejects.toThrow('Unknown RIN_PROFILE "nonexistent"');
    } finally {
      rmSync(ws, { recursive: true, force: true });
    }
  });
});
