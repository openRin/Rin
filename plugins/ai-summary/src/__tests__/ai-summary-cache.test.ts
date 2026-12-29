import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { Router } from "@openrin/contracts/router";
import { renderHtmlDocument } from "@openrin/jsx";
import type { ServerEnv } from "@openrin/server";
import * as aiProvider from "@openrin/server/ai-provider";
import { handleAppError } from "@openrin/server/errors";
import { generateAiSummaryForEntry } from "../server/generate.ts";
import { createAiSummaryRoutes } from "../server/routes.ts";
import aiSummaryServerPlugin from "../server.ts";
import { aiSummarySsrPlugin } from "../ssr.tsx";

const spies: Array<{ mockRestore: () => void }> = [];

afterEach(() => {
  for (const s of spies.splice(0)) s.mockRestore();
});

describe("ai-summary cache_epoch gating", () => {
  test("skips cache_epoch bump for draft entries and bumps for published entries", async () => {
    const aiSpy = spyOn(aiProvider, "runAiChatCompletion").mockResolvedValue({
      ok: true,
      text: "Short summary.",
      provider: "external-api",
    });
    spies.push(aiSpy);

    const makeDb = (status: string) => {
      const batchCalls: Array<{ sql: string; args: unknown[] }> = [];
      const db = {
        prepare: (sql: string) => {
          const stmt = {
            _sql: sql,
            _args: [] as unknown[],
            bind(...args: unknown[]) {
              stmt._args = args;
              return stmt;
            },
          };
          return stmt;
        },
        batch: async (stmts: Array<{ _sql: string; _args: unknown[] }>) => {
          for (const s of stmts) batchCalls.push({ sql: s._sql, args: s._args });
          return stmts.map((s) => {
            if (s._sql.includes("FROM site_settings")) {
              return {
                results: [
                  {
                    value_json: JSON.stringify({
                      apiUrl: "https://api.example/v1",
                      apiKey: "k",
                      model: "m",
                      prompt: "p",
                    }),
                  },
                ],
              };
            }
            if (s._sql.includes("FROM entry_translations")) {
              return {
                results: [
                  { id: 1, locale: "en", title: "Hello", plain_text: "Body", entry_status: status },
                ],
              };
            }
            if (s._args.includes("cache.epoch")) {
              return { results: [{ value_json: "2" }] };
            }
            return { results: [] };
          });
        },
      } as unknown as D1Database;
      return { db, batchCalls };
    };

    const draft = makeDb("draft");
    const resDraft = await generateAiSummaryForEntry(draft.db, 1, "en");
    expect(resDraft.ok).toBe(true);
    expect(draft.batchCalls.some((q) => q.args.includes("cache.epoch"))).toBe(false);

    const pub = makeDb("published");
    const resPub = await generateAiSummaryForEntry(pub.db, 1, "en");
    expect(resPub.ok).toBe(true);
    expect(pub.batchCalls.some((q) => q.args.includes("cache.epoch"))).toBe(true);
  });

  test("aiSummarySsrPlugin renders entry:before-content slot for normal and protected entries", async () => {
    let slotHandler: ((ctx: Record<string, unknown>) => { node: unknown } | null) | undefined;
    aiSummarySsrPlugin.apply(
      {
        require: () => ({
          addSlot(name: string, fn: typeof slotHandler) {
            if (name === "entry:before-content") slotHandler = fn;
            return () => {};
          },
        }),
        onDispose() {},
      } as never,
      {},
    );
    expect(slotHandler).toBeDefined();
    const site = { t: (k: string) => (k === "entry.aiSummaryTitle" ? "AI Summary" : k) };

    const normal = slotHandler!({
      mode: "entry",
      site,
      model: { entry: { aiSummary: "Hello summary.", isProtected: false } },
    });
    const normalHtml = await renderHtmlDocument(normal!.node as never);
    expect(normalHtml).toContain('class="rin-ai-summary"');
    expect(normalHtml).toContain('data-rin-ai-summary-body=""');
    expect(normalHtml).toContain("Hello summary.");

    const hidden = slotHandler!({
      mode: "entry",
      site,
      model: { entry: { aiSummary: null, isProtected: true } },
    });
    const hiddenHtml = await renderHtmlDocument(hidden!.node as never);
    expect(hiddenHtml).toContain('data-rin-ai-summary=""');
    expect(hiddenHtml).toContain("hidden");

    const none = slotHandler!({
      mode: "entry",
      site,
      model: { entry: { aiSummary: null, isProtected: false } },
    });
    expect(none).toBeNull();
  });

  test("POST /:id/ai-summary contains writeProvenance for draft, unlisted, and published entries", async () => {
    const aiSpy = spyOn(aiProvider, "runAiChatCompletion").mockResolvedValue({
      ok: true,
      text: "Summary text.",
      provider: "external-api",
    });
    spies.push(aiSpy);

    const runCase = async (status: string, listed: number) => {
      const tracker = { mutatedTags: new Set<string>(), structuralTables: new Set<string>() };
      const db = {
        prepare: (sql: string) => {
          const stmt = {
            _sql: sql,
            _args: [] as unknown[],
            bind(...args: unknown[]) {
              stmt._args = args;
              return stmt;
            },
            first: async () =>
              sql.includes("FROM entries") ? { id: 7, author_id: 1, status, listed } : null,
          };
          return stmt;
        },
        batch: async (stmts: Array<{ _sql: string; _args: unknown[] }>) => {
          for (const s of stmts) {
            if (/^UPDATE entry_translations/i.test(s._sql)) {
              tracker.mutatedTags.add("entry:7");
              tracker.mutatedTags.add("entries:list");
              tracker.mutatedTags.add("tags:list");
              tracker.mutatedTags.add("table:entry_translations");
              tracker.structuralTables.add("entry_translations");
            }
          }
          return stmts.map((s) => {
            if (s._sql.includes("FROM site_settings")) return { results: [] };
            if (s._sql.includes("FROM entry_translations")) {
              return {
                results: [
                  {
                    id: 1,
                    locale: "en",
                    title: "T",
                    plain_text: "Body",
                    entry_status: status,
                    entry_listed: listed,
                  },
                ],
              };
            }
            if (s._args.includes("cache.epoch")) return { results: [{ value_json: "2" }] };
            return { results: [] };
          });
        },
      } as unknown as D1Database;

      const app = new Router<ServerEnv>();
      app.onError(handleAppError);
      app.use("*", async (c, next) => {
        c.set("db", db as never);
        c.set("rawDb", db);
        c.set("user", { id: 1, role: "admin", status: "active" } as never);
        c.set("writeProvenance", tracker as never);
        await next();
      });
      app.route("/v1/admin/entries", createAiSummaryRoutes());
      const res = await app.fetch(
        new Request("https://rin.example/v1/admin/entries/7/ai-summary", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ locale: "en", contentMd: "Hello" }),
        }),
        {} as never,
        { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext,
      );
      expect(res.status).toBe(200);
      return tracker;
    };

    const draft = await runCase("draft", 1);
    expect([...draft.mutatedTags]).toEqual([]);
    expect([...draft.structuralTables]).toEqual([]);

    const unlisted = await runCase("published", 0);
    expect(unlisted.mutatedTags.has("entry:7")).toBe(true);
    expect(unlisted.mutatedTags.has("entries:list")).toBe(false);
    expect(unlisted.mutatedTags.has("table:entry_translations")).toBe(false);

    const listed = await runCase("published", 1);
    expect(listed.mutatedTags.has("entry:7")).toBe(true);
    expect(listed.mutatedTags.has("entries:list")).toBe(true);
  });

  test("ai-summary queue handler propagates failure for retry, marks final job failed, skips missing translation, and scopes drafts to none", async () => {
    const handlers = new Map<
      string,
      (data: Record<string, unknown>, qCtx: Record<string, unknown>) => Promise<void>
    >();
    const fakeCtx = {
      require: (name: string) =>
        name === "queue"
          ? {
              register: (
                type: string,
                fn: (data: Record<string, unknown>, qCtx: Record<string, unknown>) => Promise<void>,
              ) => {
                handlers.set(type, fn);
                return () => {};
              },
            }
          : {},
      inject: () => {},
      on: () => () => {},
      onDispose: () => {},
    };
    aiSummaryServerPlugin.apply(fakeCtx as never, {});
    const handler = handlers.get("ai-summary")!;
    expect(handler).toBeDefined();

    const makeQueueDb = (status: string, hasRow = true) =>
      ({
        prepare: (sql: string) => {
          const stmt = {
            _sql: sql,
            _args: [] as unknown[],
            bind(...args: unknown[]) {
              stmt._args = args;
              return stmt;
            },
          };
          return stmt;
        },
        batch: async (stmts: Array<{ _sql: string; _args: unknown[] }>) =>
          stmts.map((s) => {
            if (s._sql.includes("FROM site_settings")) return { results: [] };
            if (s._sql.includes("FROM entry_translations")) {
              return {
                results: hasRow
                  ? [
                      {
                        id: 1,
                        locale: "en",
                        title: "T",
                        plain_text: "Body",
                        entry_status: status,
                        entry_listed: 1,
                      },
                    ]
                  : [],
              };
            }
            if (s._args.includes("cache.epoch")) return { results: [{ value_json: "2" }] };
            return { results: [] };
          }),
      }) as unknown as D1Database;

    const failSpy = spyOn(aiProvider, "runAiChatCompletion").mockResolvedValue({
      ok: false,
      reason: "upstream 502",
    });
    spies.push(failSpy);

    const advances: Array<{ status: string; detail?: Record<string, unknown> }> = [];
    const job = {
      advance: async (status: string, detail?: Record<string, unknown>) => {
        advances.push({ status, detail });
      },
    };

    // Non-final attempt throws for queue retry
    await expect(
      handler(
        { entryId: 1, locale: "en" },
        { db: makeQueueDb("published"), env: {}, isFinalAttempt: false, job },
      ),
    ).rejects.toThrow("upstream 502");

    // Final attempt with job records failed + cacheScope: none
    await handler(
      { entryId: 1, locale: "en" },
      { db: makeQueueDb("published"), env: {}, isFinalAttempt: true, job },
    );
    expect(advances.at(-1)).toEqual({
      status: "failed",
      detail: { error: "upstream 502", cacheScope: "none" },
    });

    // Missing translation skips cleanly without throwing
    await handler(
      { entryId: 1, locale: "en" },
      { db: makeQueueDb("published", false), env: {}, isFinalAttempt: false, job },
    );
    expect(advances.at(-1)).toEqual({ status: "skipped", detail: { cacheScope: "none" } });

    // Success on draft uses cacheScope: "none"; published uses "entry:1"
    failSpy.mockResolvedValue({ ok: true, text: "Done.", provider: "external-api" });
    await handler(
      { entryId: 1, locale: "en" },
      { db: makeQueueDb("draft"), env: {}, isFinalAttempt: true, job },
    );
    expect(advances.at(-1)).toEqual({ status: "completed", detail: { cacheScope: "none" } });

    await handler(
      { entryId: 1, locale: "en" },
      { db: makeQueueDb("published"), env: {}, isFinalAttempt: true, job },
    );
    expect(advances.at(-1)).toEqual({ status: "completed", detail: { cacheScope: "entry:1" } });
  });
});
