import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { createApiApp, type RinEnv } from "@openrin/server";
import { createSqliteD1Mock } from "./d1-mock.ts";

function createEmptyShellEnv(): RinEnv {
  const sqlite = new Database(":memory:");
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS site_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, is_public INTEGER DEFAULT 0 NOT NULL, updated_at TEXT DEFAULT '' NOT NULL);
    CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT UNIQUE, email TEXT UNIQUE, password_hash TEXT, role TEXT DEFAULT 'admin', display_name TEXT, avatar_url TEXT, bio TEXT, status TEXT DEFAULT 'active', created_at TEXT DEFAULT '', updated_at TEXT DEFAULT '');
    CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, user_id INTEGER, expires_at TEXT, created_at TEXT DEFAULT '');
    CREATE TABLE IF NOT EXISTS api_tokens (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, name TEXT, token_hash TEXT, prefix TEXT, scopes_json TEXT DEFAULT '[]', last_used_at TEXT, expires_at TEXT, created_at TEXT DEFAULT '');
    CREATE TABLE IF NOT EXISTS entries (id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT DEFAULT 'post', slug TEXT UNIQUE, status TEXT DEFAULT 'published', pinned INTEGER DEFAULT 0, listed INTEGER DEFAULT 1, cover_image TEXT, author_id INTEGER, published_at TEXT, created_at TEXT DEFAULT '', updated_at TEXT DEFAULT '');
    CREATE TABLE IF NOT EXISTS entry_translations (id INTEGER PRIMARY KEY AUTOINCREMENT, entry_id INTEGER, locale TEXT, title TEXT, summary TEXT, ai_summary TEXT, content_md TEXT, rendered_html TEXT, toc_json TEXT DEFAULT '[]', render_version INTEGER DEFAULT 1, sort_order INTEGER DEFAULT 0, created_at TEXT DEFAULT '', updated_at TEXT DEFAULT '');
    CREATE TABLE IF NOT EXISTS media_assets (id INTEGER PRIMARY KEY AUTOINCREMENT, object_key TEXT, url TEXT, mime_type TEXT, size INTEGER, width INTEGER, height INTEGER, uploader_id INTEGER, created_at TEXT DEFAULT '');
    CREATE TABLE IF NOT EXISTS media_variants (id INTEGER PRIMARY KEY AUTOINCREMENT, asset_id INTEGER, preset TEXT, object_key TEXT, url TEXT, width INTEGER, height INTEGER, size INTEGER, created_at TEXT DEFAULT '');
  `);
  return {
    DB: createSqliteD1Mock(sqlite) as unknown as D1Database,
    ENVIRONMENT: "test",
  } as unknown as RinEnv;
}

describe("empty-shell createApiApp({ plugins: [] })", () => {
  test("boots kernel routes and returns 404 for unmounted domain plugin routes", async () => {
    const app = createApiApp({ plugins: [] });
    const env = createEmptyShellEnv();

    const healthRes = await app.request("/v1/health", {}, env);
    expect(healthRes.status).toBe(200);

    const siteRes = await app.request("/v1/site", {}, env);
    expect(siteRes.status).toBe(200);

    for (const path of [
      "/v1/moments",
      "/v1/comments",
      "/v1/friends",
      "/v1/search?q=test",
      "/v1/mcp",
      "/v1/admin/entries",
    ]) {
      const res = await app.request(path, {}, env);
      expect(res.status).toBe(404);
    }
  });
});
