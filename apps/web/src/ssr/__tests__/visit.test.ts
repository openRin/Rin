/// <reference types="bun" />
import { describe, expect, test } from "bun:test";
import { handleVisitFast } from "../../handlers/visit.ts";
import { invalidateIsolateCaches } from "../../lib/isolate-cache.ts";

function createMockDb(options: {
  modulesJson?: string;
  entryRow?: { status: string; pv: number | null; hll_data: string | null };
}) {
  const writes: Array<{ sql: string; args: unknown[] }> = [];
  let batchCalls = 0;

  function makePrepared(sql: string, args: unknown[] = []) {
    return {
      bind(...bound: unknown[]) {
        return makePrepared(sql, bound);
      },
      async all() {
        if (sql.includes("FROM site_settings")) {
          return {
            results: options.modulesJson ? [{ value_json: options.modulesJson }] : [],
          };
        }
        return {
          results: options.entryRow ? [options.entryRow] : [],
        };
      },
      async run() {
        writes.push({ sql, args });
        return { success: true };
      },
    };
  }

  const DB = {
    prepare(sql: string) {
      return makePrepared(sql);
    },
    async batch(stmts: Array<ReturnType<typeof makePrepared>>) {
      batchCalls += 1;
      return Promise.all(stmts.map((s) => s.all()));
    },
  } as unknown as D1Database;

  return { DB, writes, getBatchCalls: () => batchCalls };
}

describe("handleVisitFast", () => {
  test("rejects invalid payloads and missing entries", async () => {
    const { DB } = createMockDb({});
    const badReq = new Request("https://rin.example/api/v1/analytics/visit", {
      method: "POST",
      body: JSON.stringify({ entryId: -1 }),
    });
    expect((await handleVisitFast(badReq, { DB })).status).toBe(400);

    const missingReq = new Request("https://rin.example/api/v1/analytics/visit", {
      method: "POST",
      body: JSON.stringify({ entryId: 99 }),
    });
    expect((await handleVisitFast(missingReq, { DB })).status).toBe(404);
  });

  test("batches settings + entry read in 1 RTT and schedules non-blocking upsert via waitUntil", async () => {
    invalidateIsolateCaches();
    const { DB, writes, getBatchCalls } = createMockDb({
      modulesJson: JSON.stringify({ analytics: true }),
      entryRow: { status: "published", pv: 10, hll_data: "" },
    });

    const waitUntilPromises: Promise<unknown>[] = [];
    const req = new Request("https://rin.example/api/v1/analytics/visit", {
      method: "POST",
      headers: { "cf-connecting-ip": "1.2.3.4", "user-agent": "RinTest/1.0" },
      body: JSON.stringify({ entryId: 7 }),
    });

    const res = await handleVisitFast(req, { DB }, { waitUntil: (p) => waitUntilPromises.push(p) });

    expect(res.status).toBe(200);
    expect(getBatchCalls()).toBe(1);
    expect(waitUntilPromises).toHaveLength(1);
    await Promise.all(waitUntilPromises);
    expect(writes).toHaveLength(1);
    expect(writes[0]?.args.slice(0, 2)).toEqual([7, 11]);

    const body = (await res.json()) as { entryId: number; pv: number; uv: number };
    expect(body.entryId).toBe(7);
    expect(body.pv).toBe(11);
    expect(body.uv).toBe(1);
  });
});
