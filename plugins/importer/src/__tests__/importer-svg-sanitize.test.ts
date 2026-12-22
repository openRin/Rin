import { describe, expect, test } from "bun:test";
import type { ImportResultDTO } from "@openrin/blog-core/contracts";
import type { RinDatabase } from "@openrin/db";
import type { ServerEnv } from "@openrin/server";
import { uploadArchiveImages } from "../lib/importer-archive-import-media.ts";

function makeMockR2() {
  const puts: Array<{ key: string; bytes: Uint8Array; contentType: string }> = [];
  const bucket = {
    async get() {
      return null;
    },
    async head() {
      return null;
    },
    async delete() {},
    async list() {
      return { objects: [], truncated: false };
    },
    async put(key: string, body: Uint8Array, opts?: { httpMetadata?: { contentType?: string } }) {
      puts.push({
        key,
        bytes: body instanceof Uint8Array ? body : new Uint8Array(body),
        contentType: opts?.httpMetadata?.contentType ?? "",
      });
    },
  };
  return { bucket, puts };
}

function makeMockDb() {
  const inserts: Array<Record<string, unknown>> = [];
  const db = {
    prepare() {
      return {
        bind(...args: unknown[]) {
          inserts.push({ args });
          return this;
        },
      };
    },
  };
  return { db: db as unknown as RinDatabase, inserts };
}

describe("importer archive SVG sanitization", () => {
  test("strips dangerous script/event handlers from SVG uploads and rejects non-SVG payloads", async () => {
    const r2 = makeMockR2();
    const { db } = makeMockDb();
    const env = { MEDIA_BUCKET: r2.bucket } as unknown as ServerEnv["Bindings"];
    const stats: ImportResultDTO = {
      importedPosts: 0,
      importedPages: 0,
      importedComments: 0,
      importedFriends: 0,
      importedMoments: 0,
      importedMedia: 0,
      skipped: 0,
      errors: [],
    };
    const maliciousSvg = new TextEncoder().encode(
      '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script><rect width="10" height="10"/></svg>',
    );
    const fakeSvg = new TextEncoder().encode("<script>alert(3)</script>");

    await uploadArchiveImages({
      db,
      env,
      userId: 1,
      archive: {
        version: 2,
        imageFiles: new Map<string, Uint8Array>([
          ["media/evil.svg", maliciousSvg],
          ["media/fake.svg", fakeSvg],
        ]),
      } as never,
      imagesToProcess: [
        {
          path: "media/evil.svg",
          originalUrl: "/blob/evil.svg",
          mimeType: "image/svg+xml",
          bytes: maliciousSvg,
        },
        {
          path: "media/fake.svg",
          originalUrl: "/blob/fake.svg",
          mimeType: "image/svg+xml",
          bytes: fakeSvg,
        },
      ],
      isV2: true,
      existingMediaRows: [],
      rawS3Json: undefined,
      stats,
    });

    expect(r2.puts).toHaveLength(1);
    const stored = new TextDecoder().decode(r2.puts[0]!.bytes);
    expect(stored).toContain("<svg");
    expect(stored).not.toContain("<script");
    expect(stored).not.toContain("onload");
    expect(stats.errors.some((e) => e.includes("fake.svg"))).toBe(true);
  });
});
