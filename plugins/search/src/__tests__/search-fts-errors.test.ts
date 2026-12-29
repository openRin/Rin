import { describe, expect, test } from "bun:test";
import searchServerPlugin from "../server.ts";

function mountSearchPlugin(db: D1Database) {
  const queueHandlers = new Map<
    string,
    (data: Record<string, unknown>, taskCtx: Record<string, unknown>) => Promise<void>
  >();
  const eventHandlers = new Map<string, (payload: Record<string, unknown>) => Promise<void>>();
  const fakeCtx = {
    require: (name: string) => {
      if (name === "db") return { raw: db };
      if (name === "router") return { lazy: () => () => {} };
      if (name === "queue") {
        return {
          register: (
            type: string,
            fn: (data: Record<string, unknown>, taskCtx: Record<string, unknown>) => Promise<void>,
          ) => {
            queueHandlers.set(type, fn);
            return () => {};
          },
        };
      }
      return {};
    },
    inject: (deps: string[], fn: (subCtx: unknown) => void) => {
      if (deps.includes("queue")) fn(fakeCtx);
    },
    on: (event: string, fn: (payload: Record<string, unknown>) => Promise<void>) => {
      eventHandlers.set(event, fn);
      return () => {};
    },
    provide: () => () => {},
    onDispose: () => {},
  };
  searchServerPlugin.apply(fakeCtx as never, {});
  return { queueHandlers, eventHandlers };
}

function makeFailingFtsDb(error: Error): D1Database {
  const stmt = {
    bind() {
      return stmt;
    },
    all: async () => ({
      results: [{ id: 1, locale: "en", title: "T", summary: "S", plain_text: "P" }],
    }),
    run: async () => {
      throw error;
    },
  };
  return {
    prepare: () => stmt,
    batch: async () => {
      throw error;
    },
  } as unknown as D1Database;
}

describe("search FTS error propagation", () => {
  test("ignores missing FTS table/module errors and propagates quota/other errors", async () => {
    const missingDb = makeFailingFtsDb(new Error("D1_ERROR: no such table: entries_fts"));
    const quotaDb = makeFailingFtsDb(
      new Error("D1_ERROR: Your account has exceeded D1 write quota"),
    );

    const origErr = console.error;
    console.error = () => {};
    try {
      const missing = mountSearchPlugin(missingDb);
      await missing.queueHandlers.get("search:sync-fts-batch")!(
        { action: "delete", entryIds: [1, 2] },
        { db: missingDb },
      );
      await missing.queueHandlers.get("search:sync-fts-batch")!(
        { action: "publish", entryIds: [1, 2] },
        { db: missingDb },
      );
      await missing.eventHandlers.get("entry:plain-text-updated")!({
        db: missingDb,
        rows: [{ translationId: 1, entryId: 1, locale: "en", plainText: "hello" }],
      });

      const quota = mountSearchPlugin(quotaDb);
      await expect(
        quota.queueHandlers.get("search:sync-fts-batch")!(
          { action: "delete", entryIds: [1, 2] },
          { db: quotaDb },
        ),
      ).rejects.toThrow("exceeded D1 write quota");
      await expect(
        quota.queueHandlers.get("search:sync-fts-batch")!(
          { action: "publish", entryIds: [1, 2] },
          { db: quotaDb },
        ),
      ).rejects.toThrow("exceeded D1 write quota");
      await expect(
        quota.eventHandlers.get("entry:plain-text-updated")!({
          db: quotaDb,
          rows: [{ translationId: 1, entryId: 1, locale: "en", plainText: "hello" }],
        }),
      ).rejects.toThrow("exceeded D1 write quota");
      await expect(
        quota.eventHandlers.get("entry:after-delete")!({
          db: quotaDb,
          entryId: 1,
        }),
      ).rejects.toThrow("exceeded D1 write quota");
    } finally {
      console.error = origErr;
    }
  });
});
