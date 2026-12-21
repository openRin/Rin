import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { renderHtmlDocument } from "@openrin/jsx";
import * as aiProvider from "@openrin/server/ai-provider";
import { generateAiSummaryForEntry } from "../server/generate.ts";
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
});
