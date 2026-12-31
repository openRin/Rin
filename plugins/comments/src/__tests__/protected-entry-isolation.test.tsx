/** @jsxImportSource @openrin/jsx */
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fetchEntryPageFast } from "@openrin/blog-core";
import type { CommentDTO } from "@openrin/blog-core/contracts";
import type { FastBatchContributor } from "@openrin/blog-core/fast-reader";
import type { TranslateFn } from "@openrin/i18n/async";
import { renderNode } from "@openrin/jsx";
import type { SsrRegistryService } from "@openrin/plugin-kernel/ssr";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import { commentsSsrPlugin } from "../ssr.tsx";

const MIGRATIONS_DIR = resolve(import.meta.dir, "../../../../migrations");
const NOW_ISO = "2026-03-10T00:00:00.000Z";
const PAST_ISO = "2026-03-05T08:30:00.000Z";
const fakeT: TranslateFn = (key) => key;

function createSsrHarness() {
  const sqlite = new Database(":memory:");
  for (const file of [
    "0000_init.sql",
    "0002_entry_translation_order.sql",
    "0011_entry_password.sql",
    "0019_comment_images.sql",
  ]) {
    sqlite.exec(readFileSync(resolve(MIGRATIONS_DIR, file), "utf8"));
  }

  sqlite
    .prepare(
      "INSERT INTO users (id, username, display_name, password_hash, role, status, created_at, updated_at) VALUES (1, 'admin', 'Admin', 'hash', 'admin', 'active', ?, ?)",
    )
    .run(NOW_ISO, NOW_ISO);

  const insertEntry = sqlite.prepare(
    "INSERT INTO entries (id, slug, type, status, listed, author_id, password_hash, password_hint, published_at, created_at, updated_at) VALUES (?, ?, 'post', 'published', 1, 1, ?, ?, ?, ?, ?)",
  );
  insertEntry.run(1, "open-post", null, null, PAST_ISO, PAST_ISO, PAST_ISO);
  insertEntry.run(2, "locked-post", "$scrypt$secret-hash", "my-hint", PAST_ISO, PAST_ISO, PAST_ISO);

  const insertTr = sqlite.prepare(
    "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, sort_order, updated_at) VALUES (?, 'en', ?, '', ?, ?, 0, ?)",
  );
  insertTr.run(1, "Open Post", "Open body", "<p>Open body</p>", PAST_ISO);
  insertTr.run(2, "Locked Post", "Secret body", "<p>Secret body</p>", PAST_ISO);

  sqlite
    .prepare(
      "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES ('i18n.config', ?, 1, ?), ('comments.config', ?, 0, ?)",
    )
    .run(
      JSON.stringify({ defaultLocale: "en", enabledLocales: ["en"] }),
      NOW_ISO,
      JSON.stringify({ imagesEnabled: true, imageMaxCount: 2, imageMaxSizeKb: 200 }),
      NOW_ISO,
    );

  sqlite
    .prepare(
      "INSERT INTO comments (id, entry_id, guest_name, guest_email, content, status, created_at, updated_at) VALUES (10, 1, 'OpenReader', 'open@example.com', 'Public comment text', 'approved', ?, ?), (20, 2, 'SecretReader', 'secret@example.com', 'Confidential comment text', 'approved', ?, ?)",
    )
    .run(NOW_ISO, NOW_ISO, NOW_ISO, NOW_ISO);

  const imgData = Buffer.from("png-bytes").toString("base64");
  sqlite
    .prepare(
      "INSERT INTO comment_images (id, comment_id, entry_id, sort_order, mime_type, size_bytes, width, height, data_base64, created_at) VALUES ('11111111-1111-4111-8111-111111111111', 10, 1, 0, 'image/png', 9, 10, 10, ?, ?), ('22222222-2222-4222-8222-222222222222', 20, 2, 0, 'image/png', 9, 10, 10, ?, ?)",
    )
    .run(imgData, NOW_ISO, imgData, NOW_ISO);

  const batchExtensions: Array<(ctx: Record<string, unknown>) => Record<string, unknown> | null> =
    [];
  let afterContentSlot: ((ctx: Record<string, unknown>) => unknown) | null = null;

  const fakeSsr = {
    extendPageBatch: (
      kind: string,
      fn: (ctx: Record<string, unknown>) => Record<string, unknown> | null,
    ) => {
      if (kind === "entry") batchExtensions.push(fn);
      return () => {};
    },
    addSlot: (name: string, fn: (ctx: Record<string, unknown>) => unknown) => {
      if (name === "entry:after-content") afterContentSlot = fn;
      return () => {};
    },
  } as unknown as SsrRegistryService;

  commentsSsrPlugin.apply(
    {
      require: () => fakeSsr,
      onDispose: () => {},
    } as never,
    undefined as never,
  );

  const d1 = createSqliteD1Mock(sqlite);
  const contributors: FastBatchContributor[] = batchExtensions.map((factory) => ({
    buildStatements: (session, ctx) =>
      ((factory({ db: session, params: ctx }) as { statements?: D1PreparedStatement[] } | null)
        ?.statements ?? []) as D1PreparedStatement[],
    parseResults: (results, offset, state, _variants, stmtCount = 0) => {
      const ext = factory({
        db: d1,
        params: { subQuery: "(SELECT e.id FROM entries e WHERE e.slug = ? LIMIT 1)", bindArgs: [] },
      }) as {
        parse?: (results: D1Result<unknown>[], state: Record<string, unknown>) => void;
      } | null;
      ext?.parse?.(results.slice(offset, offset + stmtCount), state as Record<string, unknown>);
      return stmtCount;
    },
  }));

  return { d1, contributors, getAfterContentSlot: () => afterContentSlot };
}

describe("commentsSsrPlugin protected entry isolation", () => {
  test("extendPageBatch excludes comments and comment_images for password-protected entries while serving unprotected entries", async () => {
    const h = createSsrHarness();

    let observedStateComments: unknown;
    let observedStateImages: unknown;
    const observerContributor: FastBatchContributor = {
      buildStatements: (session) => [session.prepare("SELECT 1 AS ok")],
      parseResults: (_r, _o, state) => {
        observedStateComments = state.comments;
        observedStateImages = state.extras?.commentImagesById;
        return 1;
      },
    };
    const lockedPage = await fetchEntryPageFast(h.d1, "locked-post", undefined, {
      type: "post",
      contributors: [...h.contributors, observerContributor],
      locale: "en",
    });
    const lockedBuilt = lockedPage.buildEntry("en");
    expect(lockedBuilt).not.toBeNull();
    expect(lockedBuilt!.entry.isProtected).toBe(true);
    expect(observedStateComments).toEqual([]);
    expect(observedStateImages).toBeUndefined();
    expect(lockedBuilt!.comments).toEqual([]);
    expect(lockedBuilt!.extras).toEqual({});
    expect(JSON.stringify(lockedPage.extras ?? {})).not.toContain("Confidential comment text");
    expect(JSON.stringify(lockedPage.extras ?? {})).not.toContain(
      "22222222-2222-4222-8222-222222222222",
    );

    const openPage = await fetchEntryPageFast(h.d1, "open-post", undefined, {
      type: "post",
      contributors: h.contributors,
      locale: "en",
    });
    const openBuilt = openPage.buildEntry("en");
    expect(openBuilt).not.toBeNull();
    expect(openBuilt!.entry.isProtected).toBe(false);
    expect(openBuilt!.comments).toHaveLength(1);
    expect(openBuilt!.comments[0]?.content).toBe("Public comment text");
    const openImagesById = openBuilt!.extras?.commentImagesById as
      | Record<number, Array<{ id: string }>>
      | undefined;
    expect(openImagesById?.[10]?.[0]?.id).toBe("11111111-1111-4111-8111-111111111111");
  });

  test("entry:after-content skips rendering StaticComments and images when entry.isProtected is true", () => {
    const h = createSsrHarness();
    const slot = h.getAfterContentSlot();
    expect(slot).not.toBeNull();

    const leakedComment: CommentDTO = {
      id: 20,
      entryId: 2,
      parentId: null,
      authorName: "SecretReader",
      authorAvatar: null,
      authorWebsite: null,
      isRegisteredUser: false,
      content: "Confidential comment text",
      status: "approved",
      createdAt: NOW_ISO,
    };
    const extras = {
      commentsImageConfig: { imagesEnabled: true, imageMaxCount: 2, imageMaxSizeKb: 200 },
      commentImagesById: {
        20: [
          {
            id: "22222222-2222-4222-8222-222222222222",
            url: "/api/v1/comments/images/22222222-2222-4222-8222-222222222222",
            mimeType: "image/png",
            sizeBytes: 9,
            width: 10,
            height: 10,
          },
        ],
      },
    };

    const lockedNode = slot!({
      mode: "entry",
      site: { locale: "en", defaultLocale: "en", t: fakeT },
      model: { entry: { id: 2, isProtected: true }, comments: [leakedComment], extras },
      renderIsland: () => null,
    });
    expect(lockedNode).toBeNull();

    const openNode = slot!({
      mode: "entry",
      site: { locale: "en", defaultLocale: "en", t: fakeT },
      model: { entry: { id: 2, isProtected: false }, comments: [leakedComment], extras },
      renderIsland: () => null,
    });
    const openHtml = renderNode(openNode as never);
    expect(openHtml).toContain("Confidential comment text");
    expect(openHtml).toContain("/api/v1/comments/images/22222222-2222-4222-8222-222222222222");
  });
});
