import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { BUNDLED_MIGRATIONS } from "@openrin/db/migrations";
import { getJobById } from "@openrin/server/task-manager";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import { enqueueEntryCompileBatch } from "../server/entries-shared.ts";

describe("enqueueEntryCompileBatch deduplication", () => {
  test("rapid consecutive compile batches for the same entry supersede the prior active job", async () => {
    const sqlite = new Database(":memory:");
    try {
      for (const m of BUNDLED_MIGRATIONS) sqlite.exec(m.sql);
      const db = createSqliteD1Mock(sqlite);
      const sent: Array<{ type: string; _job?: { id: string; generation: number } }> = [];
      const env = {
        DB: db,
        TASK_QUEUE: {
          send: async (msg: unknown) => {
            sent.push(msg as { type: string; _job?: { id: string; generation: number } });
          },
          sendBatch: async (batch: ReadonlyArray<{ body: unknown }>) => {
            for (const item of batch) {
              sent.push(item.body as { type: string; _job?: { id: string; generation: number } });
            }
          },
        },
      } as never;

      await enqueueEntryCompileBatch(
        env,
        db,
        [{ type: "entries:compile-translation", data: { entryId: 1, locale: "zh-CN", rev: 1 } }],
        { entryId: 1, userId: 1 },
      );
      await enqueueEntryCompileBatch(
        env,
        db,
        [{ type: "entries:compile-translation", data: { entryId: 1, locale: "zh-CN", rev: 2 } }],
        { entryId: 1, userId: 1 },
      );

      const firstJobId = sent[0]?._job?.id;
      const secondJobId = sent[1]?._job?.id;
      expect(firstJobId).toBeDefined();
      expect(secondJobId).toBeDefined();
      expect(secondJobId).not.toBe(firstJobId);

      const first = await getJobById(db, firstJobId!);
      const second = await getJobById(db, secondJobId!);
      expect(first?.status).toBe("cancelled");
      expect(second?.status).toBe("queued");
      expect(second?.dedupeKey).toBe("entries:compile:1");
    } finally {
      sqlite.close();
    }
  });
});
