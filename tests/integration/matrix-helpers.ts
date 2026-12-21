import { Database } from "bun:sqlite";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import type { PluginMigration } from "@openrin/plugin-kernel/server";
import type { RegisteredServerPluginEntry, RinEnv } from "@openrin/server";
import { createSqliteD1Mock } from "../server/d1-mock.ts";

export const RIN_ROOT = resolve(import.meta.dir, "../..");
const KERNEL_MIGRATIONS_DIR = resolve(RIN_ROOT, "node_modules/@openrin/db/migrations");

const MIME_BY_EXT: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
};

export interface WorkerModule {
  fetch: (
    request: Request,
    env: Record<string, unknown>,
    ctx?: ExecutionContext,
  ) => Promise<Response>;
}

export interface DirStats {
  rawBytes: number;
  gzipBytes: number;
  fileCount: number;
}

export function measureDir(dir: string, extRe: RegExp): DirStats {
  if (!existsSync(dir)) return { rawBytes: 0, gzipBytes: 0, fileCount: 0 };
  let rawBytes = 0;
  let gzipBytes = 0;
  let fileCount = 0;
  const walk = (cur: string) => {
    for (const entry of readdirSync(cur, { withFileTypes: true })) {
      const full = join(cur, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (extRe.test(entry.name)) {
        const buf = readFileSync(full);
        rawBytes += buf.byteLength;
        gzipBytes += gzipSync(buf).byteLength;
        fileCount += 1;
      }
    }
  };
  walk(dir);
  return { rawBytes, gzipBytes, fileCount };
}

export function formatBundleStats(label: string, ws: string): string {
  const worker = measureDir(resolve(ws, ".rin/dist/web/server"), /\.js$/);
  const client = measureDir(resolve(ws, ".rin/dist/web/client/assets"), /\.(?:js|css)$/);
  const admin = measureDir(resolve(ws, ".rin/dist/web/client/admin"), /\.(?:js|css|html)$/);
  return `[matrix-stats] ${label}: worker=${worker.rawBytes}B/${worker.gzipBytes}Bgz (${worker.fileCount}f) client=${client.rawBytes}B/${client.gzipBytes}Bgz (${client.fileCount}f) admin=${admin.rawBytes}B/${admin.gzipBytes}Bgz (${admin.fileCount}f)`;
}

export function createLocalAssetsFetcher(clientDistDir: string): Fetcher {
  return {
    async fetch(input: RequestInfo | URL): Promise<Response> {
      const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
      let rel = decodeURIComponent(url.pathname).replace(/^\/+/, "");
      if (!rel || rel.endsWith("/")) rel += "index.html";
      const filePath = resolve(clientDistDir, rel);
      if (!filePath.startsWith(resolve(clientDistDir)) || !existsSync(filePath)) {
        return new Response("Not Found", { status: 404 });
      }
      const data = readFileSync(filePath);
      return new Response(data, {
        status: 200,
        headers: {
          "content-type": MIME_BY_EXT[extname(filePath)] ?? "application/octet-stream",
        },
      });
    },
  } as unknown as Fetcher;
}

export function createTempBuildWorkspace(
  name: string,
  options: {
    workspacePlugins: readonly string[];
    config: Record<string, unknown>;
    extraFiles?: Record<string, string>;
  },
): string {
  const ws = mkdtempSync(join(tmpdir(), `rin-matrix-${name}-`));
  mkdirSync(resolve(ws, "plugins"), { recursive: true });
  mkdirSync(resolve(ws, "packages"), { recursive: true });

  symlinkSync(resolve(RIN_ROOT, "node_modules"), resolve(ws, "node_modules"), "dir");
  for (const pluginId of options.workspacePlugins) {
    symlinkSync(resolve(RIN_ROOT, "plugins", pluginId), resolve(ws, "plugins", pluginId), "dir");
  }
  if (existsSync(resolve(RIN_ROOT, "packages/theme-classic"))) {
    symlinkSync(
      resolve(RIN_ROOT, "packages/theme-classic"),
      resolve(ws, "packages/theme-classic"),
      "dir",
    );
  }

  writeFileSync(
    resolve(ws, "package.json"),
    JSON.stringify({ name: `rin-matrix-${name}`, private: true, type: "module" }, null, 2),
  );
  writeFileSync(
    resolve(ws, "wrangler.jsonc"),
    JSON.stringify(
      {
        name: `rin-matrix-${name}`,
        main: "./.rin/dist/web/server/index.js",
        no_bundle: true,
        compatibility_date: "2026-09-23",
        compatibility_flags: ["nodejs_compat"],
        assets: { directory: "./.rin/dist/web/client", binding: "ASSETS" },
        d1_databases: [{ binding: "DB", database_name: `rin-matrix-${name}` }],
      },
      null,
      2,
    ),
  );
  writeFileSync(
    resolve(ws, "rin.config.ts"),
    `export default ${JSON.stringify(options.config, null, 2)};\n`,
  );

  for (const [relPath, content] of Object.entries(options.extraFiles ?? {})) {
    const abs = resolve(ws, relPath);
    mkdirSync(resolve(abs, ".."), { recursive: true });
    writeFileSync(abs, content);
  }
  return ws;
}

export async function loadCompiledWorker(ws: string): Promise<WorkerModule> {
  const entry = resolve(ws, ".rin/dist/web/server/index.js");
  const mod = (await import(`${entry}?t=${Date.now()}-${Math.random()}`)) as {
    default: WorkerModule;
  };
  return mod.default;
}

export function createSubsetSqliteDb(migrationsList: readonly (readonly PluginMigration[])[]): {
  sqlite: Database;
  d1: D1Database;
  close: () => void;
} {
  const sqlite = new Database(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  const kernelFiles = readdirSync(KERNEL_MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  for (const file of kernelFiles) {
    sqlite.exec(readFileSync(resolve(KERNEL_MIGRATIONS_DIR, file), "utf8"));
  }
  for (const list of migrationsList) {
    for (const mig of list) {
      sqlite.exec(mig.sql);
    }
  }
  return {
    sqlite,
    d1: createSqliteD1Mock(sqlite),
    close: () => sqlite.close(),
  };
}

export function seedBaseUser(sqlite: Database): number {
  const now = new Date().toISOString();
  const info = sqlite.run(
    "INSERT INTO users (username, display_name, email, role, status, created_at, updated_at) VALUES (?, ?, ?, 'admin', 'active', ?, ?)",
    ["admin", "Admin", "admin@example.com", now, now],
  );
  return Number(info.lastInsertRowid);
}

export function seedPublishedPost(
  sqlite: Database,
  authorId: number,
  slug = "hello-minimal",
  title = "Hello Minimal World",
): number {
  const now = new Date().toISOString();
  const info = sqlite.run(
    "INSERT INTO entries (slug, type, status, author_id, pinned, listed, published_at, created_at, updated_at) VALUES (?, 'post', 'published', ?, 0, 1, ?, ?, ?)",
    [slug, authorId, now, now, now],
  );
  const entryId = Number(info.lastInsertRowid);
  sqlite.run(
    "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, plain_text, sort_order, updated_at) VALUES (?, 'en', ?, ?, ?, ?, ?, 0, ?)",
    [
      entryId,
      title,
      "Minimal summary",
      "Hello from a minimal Rin build.",
      "<p>Hello from a minimal Rin build.</p>",
      "Hello from a minimal Rin build.",
      now,
    ],
  );
  return entryId;
}

export function seedMoment(sqlite: Database, authorId: number): void {
  const now = new Date().toISOString();
  sqlite.run(
    "INSERT INTO moments (author_id, content_md, rendered_html, media_json, translations_json, created_at, updated_at) VALUES (?, ?, ?, '[]', '{}', ?, ?)",
    [authorId, "A standalone moment.", "<p>A standalone moment.</p>", now, now],
  );
}

export function seedFriend(sqlite: Database): void {
  const now = new Date().toISOString();
  sqlite.run(
    "INSERT INTO friends (name, description, avatar_url, site_url, status, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, 'approved', 1, ?, ?)",
    [
      "Rin Docs",
      "Official docs",
      "https://example.com/a.png",
      "https://docs.openrin.org",
      now,
      now,
    ],
  );
}

export function toServerEntry(
  plugin: {
    id: string;
    name?: string;
    description?: string;
    defaultEnabled?: boolean;
    migrations?: readonly PluginMigration[];
  },
  overrides: { defaultEnabled?: boolean; locked?: boolean } = {},
): RegisteredServerPluginEntry {
  const defaultEnabled = overrides.defaultEnabled ?? plugin.defaultEnabled ?? true;
  return {
    id: plugin.id,
    defaultEnabled,
    ...(overrides.locked ? { locked: true } : {}),
    manifest: {
      id: plugin.id,
      name: plugin.name ?? plugin.id,
      description: plugin.description ?? "",
      defaultEnabled,
      slots: [],
      community: false,
      ...(overrides.locked ? { locked: true } : {}),
    },
    ...(plugin.migrations ? { migrations: plugin.migrations } : {}),
    load: () => plugin as never,
  };
}

export function createMockEnv(db: D1Database, assetsDir?: string): RinEnv {
  return {
    DB: db,
    JWT_SECRET: "matrix-test-secret",
    ENVIRONMENT: "test",
    ...(assetsDir ? { ASSETS: createLocalAssetsFetcher(assetsDir) } : {}),
  } as RinEnv;
}

export function cleanupTempWorkspace(ws: string): void {
  rmSync(ws, { recursive: true, force: true });
}
