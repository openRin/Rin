import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { extractTarGz, parsePluginSpecs, syncPlugins } from "../lib/plugins.ts";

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
      expect(adminGeneratedTs).toContain("COMMUNITY_ADMIN_PLUGINS");
      expect(adminGeneratedTs).toContain('"guestbook"');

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

  test("syncPlugins resolves RIN_BUILTIN_PLUGINS (default all 15, partial subset, and empty string)", async () => {
    const repoRoot = resolve(import.meta.dir, "../..");
    const ws = mkdtempSync(join(tmpdir(), "rin-builtin-sync-test-"));
    try {
      mkdirSync(resolve(ws, "apps/web/src/generated"), { recursive: true });
      mkdirSync(resolve(ws, "apps/admin/src/generated"), { recursive: true });
      // Symlink workspace plugins/ into temp workspace
      const { symlinkSync } = await import("node:fs");
      symlinkSync(resolve(repoRoot, "plugins"), resolve(ws, "plugins"));

      const allRes = await syncPlugins({ rawEnv: "", workspaceRoot: ws });
      expect(allRes.modules.length).toBe(15);
      expect(allRes.modules).toContain("auth");
      expect(allRes.modules).toContain("entries");
      expect(allRes.modules).toContain("mcp");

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
});
