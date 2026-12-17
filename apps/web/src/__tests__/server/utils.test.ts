import { describe, expect, test } from "bun:test";
import { Router } from "@openrin/contracts/router";
import { stripReasoningTags } from "@openrin/server/ai-provider";
import { AppError, handleAppError } from "@openrin/server/errors";
import { resolveSecretUpdate, validateOriginUrl } from "@openrin/server/settings-store";
import {
  escapeXml,
  parseIdParam,
  parsePagination,
  safeJsonParse,
  slugify,
  toUserDto,
} from "@openrin/server/utils";
import {
  parsePositiveFeedId,
  resolveArchiveFeedSlug,
} from "../../../../../plugins/importer/src/lib/importer-archive.ts";

describe("server utils", () => {
  test("toUserDto maps snake_case user row to UserDTO", () => {
    const dto = toUserDto({
      id: 42,
      username: "alice",
      display_name: "Alice",
      email: "alice@example.com",
      avatar_url: "/blob/a.png",
      role: "admin",
      status: "active",
      created_at: "2026-01-01T00:00:00.000Z",
    });

    expect(dto).toEqual({
      id: 42,
      username: "alice",
      displayName: "Alice",
      email: "alice@example.com",
      avatarUrl: "/blob/a.png",
      role: "admin",
      status: "active",
      createdAt: "2026-01-01T00:00:00.000Z",
    });
  });

  test("escapeXml escapes all 5 XML special characters", () => {
    expect(escapeXml(`<tag attr="a" single='b'>c & d</tag>`)).toBe(
      "&lt;tag attr=&quot;a&quot; single=&apos;b&apos;&gt;c &amp; d&lt;/tag&gt;",
    );
  });

  test("safeJsonParse returns parsed value or fallback on invalid/empty input", () => {
    expect(safeJsonParse('{"a":1}', { a: 0 })).toEqual({ a: 1 });
    expect(safeJsonParse("not-json", { a: 0 })).toEqual({ a: 0 });
    expect(safeJsonParse(null, { a: 0 })).toEqual({ a: 0 });
    expect(safeJsonParse(undefined, { a: 0 })).toEqual({ a: 0 });
  });

  test("slugify normalizes unicode and falls back cleanly", () => {
    expect(slugify("  Hello World!  ")).toBe("hello-world");
    expect(slugify("中文 标签 123")).toBe("中文-标签-123");
    expect(slugify("---", "tag")).toBe("tag");
    expect(slugify("...", "post", { timestampFallback: true })).toMatch(/^post-\d+$/);
  });

  test("parseIdParam validates integer params and min bound", async () => {
    const app = new Router();
    app.onError(handleAppError);
    app.get("/items/:id", (c) => {
      const id = parseIdParam(c, "id", "entries.invalidId", { min: 1 });
      return c.json({ id });
    });

    const okRes = await app.fetch(new Request("http://localhost/items/15"));
    expect(okRes.status).toBe(200);
    expect(await okRes.json()).toEqual({ id: 15 });

    const badRes = await app.fetch(new Request("http://localhost/items/abc"));
    expect(badRes.status).toBe(400);

    const zeroRes = await app.fetch(new Request("http://localhost/items/0"));
    expect(zeroRes.status).toBe(400);
  });

  test("parsePagination clamps limit and offset with defaults", async () => {
    const app = new Router();
    app.get("/list", (c) => c.json(parsePagination(c, { defaultLimit: 20, maxLimit: 50 })));

    const defRes = await app.fetch(new Request("http://localhost/list"));
    expect(await defRes.json()).toEqual({ limit: 20, offset: 0 });

    const clampedRes = await app.fetch(new Request("http://localhost/list?limit=999&offset=-5"));
    expect(await clampedRes.json()).toEqual({ limit: 50, offset: 0 });

    const validRes = await app.fetch(new Request("http://localhost/list?limit=12&offset=24"));
    expect(await validRes.json()).toEqual({ limit: 12, offset: 24 });
  });

  test("settings-store helpers validate origins and preserve secrets", () => {
    expect(validateOriginUrl("https://blog.example.com/path")).toBe("https://blog.example.com");
    expect(() => validateOriginUrl("ftp://bad.example.com")).toThrow(AppError);

    expect(resolveSecretUpdate("old-secret", "")).toBe("old-secret");
    expect(resolveSecretUpdate("old-secret", "   ")).toBe("old-secret");
    expect(resolveSecretUpdate("old-secret", " new-secret ")).toBe("new-secret");
    expect(resolveSecretUpdate("old-secret", undefined, true)).toBe("");
  });

  test("archive feed slug resolution never falls back to title", () => {
    expect(parsePositiveFeedId(42)).toBe(42);
    expect(parsePositiveFeedId("43")).toBe(43);
    expect(parsePositiveFeedId("0")).toBeNull();
    expect(parsePositiveFeedId(-1)).toBeNull();
    expect(parsePositiveFeedId("abc")).toBeNull();

    expect(resolveArchiveFeedSlug({ id: 10, alias: "custom-alias", slug: null })).toEqual({
      slug: "custom-alias",
      feedId: 10,
    });
    expect(resolveArchiveFeedSlug({ id: 10, alias: null, slug: "my-slug" })).toEqual({
      slug: "my-slug",
      feedId: 10,
    });
    expect(resolveArchiveFeedSlug({ id: 42, alias: null, slug: null })).toEqual({
      slug: "42",
      feedId: 42,
    });
    expect(
      resolveArchiveFeedSlug({ id: "43" as unknown as number, alias: "---", slug: "   " }),
    ).toEqual({
      slug: "43",
      feedId: 43,
    });
    expect(resolveArchiveFeedSlug({ id: 0, alias: null, slug: null })).toEqual({
      slug: null,
      feedId: null,
    });
  });

  test("stripReasoningTags removes paired and unclosed reasoning blocks", () => {
    expect(stripReasoningTags("<think>internal thoughts</think>\nFinal summary.")).toBe(
      "Final summary.",
    );
    expect(
      stripReasoningTags(
        '<thinking>step 1</thinking><REASONING>step 2</REASONING>{"title":"Hello"}',
      ),
    ).toBe('{"title":"Hello"}');
    expect(stripReasoningTags("Summary text\n<think>cut off mid thought")).toBe("Summary text");
  });
});
