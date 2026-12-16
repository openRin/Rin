import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { strFromU8, unzipSync } from "fflate";
import {
  buildRinArchiveZip,
  extractInlineDataImages,
  type InlineDataImageState,
  parseRinArchiveZip,
} from "../archive.ts";
import type { RinEnv } from "../env.ts";
import { exportRinArchiveStream, importRinArchive } from "../services/importer-archive.ts";
import { createSqliteD1Mock } from "./d1-mock.ts";

function getZipEntryCompressionMethod(zipBytes: Uint8Array, filename: string): number | null {
  const nameBytes = new TextEncoder().encode(filename);
  for (let i = 0; i + 30 + nameBytes.length <= zipBytes.length; i += 1) {
    if (
      zipBytes[i] === 0x50 &&
      zipBytes[i + 1] === 0x4b &&
      zipBytes[i + 2] === 0x03 &&
      zipBytes[i + 3] === 0x04
    ) {
      const nameLen = zipBytes[i + 26]! | (zipBytes[i + 27]! << 8);
      if (nameLen === nameBytes.length) {
        let match = true;
        for (let j = 0; j < nameLen; j += 1) {
          if (zipBytes[i + 30 + j] !== nameBytes[j]) {
            match = false;
            break;
          }
        }
        if (match) {
          return zipBytes[i + 8]! | (zipBytes[i + 9]! << 8);
        }
      }
    }
  }
  return null;
}

function setupExportDb() {
  const sqlite = new Database(":memory:");
  for (const file of [
    "0000_init.sql",
    "0001_moment_translations.sql",
    "0002_entry_translation_order.sql",
    "0003_analytics_timeseries.sql",
    "0004_default_show_untranslated.sql",
    "0005_media_variants.sql",
  ]) {
    sqlite.exec(readFileSync(resolve(import.meta.dir, `../../../db/migrations/${file}`), "utf8"));
  }
  const now = new Date().toISOString();
  sqlite
    .prepare(
      "INSERT INTO users (id, username, display_name, password_hash, role, status, created_at, updated_at) VALUES (1, 'admin', 'Admin', 'hash', 'admin', 'active', ?, ?)",
    )
    .run(now, now);
  const d1 = createSqliteD1Mock(sqlite);
  return { sqlite, d1, db: d1, now };
}

describe("rin-export-v1 streaming & base64 extraction", () => {
  test("buildRinArchiveZip stores raster images with STORE (method 0) and compresses JSON (method 8)", () => {
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
    const zipBytes = buildRinArchiveZip({
      manifest: { version: "rin-export-v1", source: "next", exportedAt: "2026-12-16T00:00:00Z" },
      feeds: [
        {
          id: 1,
          title: "Hello",
          content: "Body",
        },
      ],
      moments: [],
      comments: [],
      friends: [],
      images: [{ path: "images/0001.png", originalUrl: "/blob/pic.png", mimeType: "image/png" }],
      imageFiles: new Map([["images/0001.png", pngBytes]]),
    });

    expect(getZipEntryCompressionMethod(zipBytes, "images/0001.png")).toBe(0);
    expect(getZipEntryCompressionMethod(zipBytes, "feeds.json")).toBe(8);
    const parsed = parseRinArchiveZip(zipBytes);
    expect(parsed.imageFiles.get("images/0001.png")).toEqual(pngBytes);
  });

  test("extractInlineDataImages extracts and deduplicates base64 images", () => {
    const pngB64 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    let idx = 0;
    const state: InlineDataImageState = {
      nextIndex: () => {
        idx += 1;
        return idx;
      },
      dedupe: new Map(),
      images: [],
      imageFiles: new Map(),
    };

    const md1 = extractInlineDataImages(`![a](data:image/png;base64,${pngB64})`, state);
    const md2 = extractInlineDataImages(`![b](data:image/png;base64,${pngB64})`, state);
    expect(md1).toBe("![a](rin-inline://images/0001.png)");
    expect(md2).toBe("![b](rin-inline://images/0001.png)");
    expect(state.images).toHaveLength(1);
    expect(state.imageFiles.get("images/0001.png")!.byteLength).toBeGreaterThan(0);
  });

  test("exportRinArchiveStream extracts inline base64 images and round-trips through importRinArchive", async () => {
    const { sqlite, d1, db, now } = setupExportDb();
    const pngB64 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

    sqlite
      .prepare(
        "INSERT INTO entries (id, slug, type, status, listed, author_id, created_at, updated_at) VALUES (1, 'inline-post', 'post', 'published', 1, 1, ?, ?)",
      )
      .run(now, now);
    sqlite
      .prepare(
        "INSERT INTO entry_translations (id, entry_id, locale, title, summary, ai_summary, content_md, rendered_html, plain_text, toc_json, sort_order, updated_at) VALUES (1, 1, 'en', 'Inline Post', '', '', ?, '<p></p>', '', '[]', 0, ?)",
      )
      .run(`Hello ![b64](data:image/png;base64,${pngB64})`, now);

    const r2Store = new Map<string, { body: Uint8Array; contentType: string }>();
    const env = {
      DB: d1,
      MEDIA_BUCKET: {
        get: async (key: string) => {
          const hit = r2Store.get(key);
          if (!hit) return null;
          return {
            body: new ReadableStream({
              start(controller) {
                controller.enqueue(hit.body);
                controller.close();
              },
            }),
            size: hit.body.byteLength,
            arrayBuffer: async () => hit.body.slice().buffer,
            httpMetadata: { contentType: hit.contentType },
            writeHttpMetadata: (h: Headers) => h.set("Content-Type", hit.contentType),
          };
        },
        put: async (
          key: string,
          value: Uint8Array,
          opts?: { httpMetadata?: { contentType?: string } },
        ) => {
          r2Store.set(key, {
            body: value,
            contentType: opts?.httpMetadata?.contentType ?? "application/octet-stream",
          });
          return null;
        },
        head: async () => null,
        delete: async (key: string) => {
          r2Store.delete(key);
        },
      } as unknown as R2Bucket,
    } as unknown as RinEnv;

    const stream = await exportRinArchiveStream(db, env);
    const zipBytes = new Uint8Array(await new Response(stream).arrayBuffer());
    const archive = unzipSync(zipBytes);
    const feedsData = JSON.parse(strFromU8(archive["feeds.json"]!));
    expect(feedsData[0].content).toBe("Hello ![b64](rin-inline://images/0001.png)");
    expect(feedsData[0].content).not.toContain("data:image/");
    expect(getZipEntryCompressionMethod(zipBytes, "images/0001.png")).toBe(0);

    // Round-trip into a fresh DB via importRinArchive
    const target = setupExportDb();
    const file = new File([zipBytes], "rin-backup.zip", { type: "application/zip" });
    const stats = await importRinArchive({
      db: target.db,
      d1: target.d1,
      env: { ...env, DB: target.d1 } as unknown as RinEnv,
      userId: 1,
      file,
      includeEntries: true,
      includeMoments: true,
      includeFriends: true,
      includeComments: true,
    });
    expect(stats.importedEntries).toBe(1);
    expect(stats.importedMedia).toBe(1);

    const importedTr = target.sqlite
      .prepare("SELECT content_md FROM entry_translations WHERE entry_id = 1")
      .get() as { content_md: string };
    expect(importedTr.content_md).toMatch(/\/blob\/uploads\/\d{4}\/\d{2}\/[0-9a-f-]+\.png/);
    expect(importedTr.content_md).not.toContain("rin-inline://");
  });
});
