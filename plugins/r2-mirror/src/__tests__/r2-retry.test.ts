import { afterEach, describe, expect, spyOn, test } from "bun:test";
import type { MirrorSyncJobDTO } from "@openrin/blog-core/contracts";
import type { RinEnv } from "@openrin/server";
import * as webHostMod from "@openrin/web-host";
import { isR2RateLimitError, putR2WithRetry } from "../mirror/r2-retry.ts";
import { renderPathToR2 } from "../mirror/render.ts";
import { writeMirrorSyncProgressIfAdvancing } from "../mirror/storage.ts";
import { claimFinalizeLock } from "../mirror/sync-chunked.ts";
import { PROGRESS_KEY } from "../mirror/types.ts";

const R2_10058_MSG = "Error: put: Reduce your concurrent request rate for the same object. (10058)";
const spies: Array<{ mockRestore: () => void }> = [];

afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});

function makeProgressJob(overrides?: Partial<MirrorSyncJobDTO>): MirrorSyncJobDTO {
  return {
    status: "running",
    total: 100,
    completed: 24,
    written: 24,
    deleted: 0,
    purged: 0,
    startedAt: "2026-12-19T16:00:00.000Z",
    updatedAt: new Date().toISOString(),
    finishedAt: null,
    durationMs: null,
    ...overrides,
  };
}

function makeProgressBucket(existing: MirrorSyncJobDTO, onPut: () => Promise<R2Object>): R2Bucket {
  return {
    get: async () => ({
      key: PROGRESS_KEY,
      etag: "etag-1",
      text: async () => JSON.stringify(existing),
    }),
    put: onPut,
  } as unknown as R2Bucket;
}

describe("isR2RateLimitError", () => {
  test("matches exact Cloudflare R2 10058 error and HTTP 429/503 hints", () => {
    expect(isR2RateLimitError(new Error(R2_10058_MSG))).toBe(true);
    expect(isR2RateLimitError(R2_10058_MSG)).toBe(true);
    expect(isR2RateLimitError({ code: 10058 })).toBe(true);
    expect(isR2RateLimitError({ code: "10058" })).toBe(true);
    expect(isR2RateLimitError({ status: 429 })).toBe(true);
    expect(isR2RateLimitError({ status: 503 })).toBe(true);
    expect(isR2RateLimitError(new Error("HTTP 429 Too Many Requests"))).toBe(true);
    expect(isR2RateLimitError(new Error("Service Unavailable (503)"))).toBe(true);
    expect(isR2RateLimitError(new Error("put failed", { cause: new Error(R2_10058_MSG) }))).toBe(
      true,
    );
  });

  test("rejects non-transient errors", () => {
    expect(isR2RateLimitError(new Error("Permission denied"))).toBe(false);
    expect(isR2RateLimitError(new Error("Invalid argument (10001)"))).toBe(false);
    expect(isR2RateLimitError(new TypeError("Invalid body"))).toBe(false);
    expect(isR2RateLimitError(new Error("HTTP 403 Forbidden"))).toBe(false);
    expect(isR2RateLimitError(new Error("404 Not Found"))).toBe(false);
    expect(isR2RateLimitError({ status: 500, message: "Internal Server Error" })).toBe(false);
    expect(isR2RateLimitError(null)).toBe(false);
    expect(isR2RateLimitError(undefined)).toBe(false);
  });
});

describe("putR2WithRetry", () => {
  test("retries transient 10058 failures with jittered backoff and succeeds", async () => {
    let calls = 0;
    const sleeps: number[] = [];
    const bucket = {
      put: async (key: string) => {
        if (++calls <= 2) throw new Error(R2_10058_MSG);
        return { key, etag: "ok" } as R2Object;
      },
    } as unknown as R2Bucket;

    const result = await putR2WithRetry(
      bucket,
      "index.html",
      "<html>ok</html>",
      { httpMetadata: { contentType: "text/html" } },
      {
        baseDelaysMs: [10, 20, 40, 80],
        randomFn: () => 0.5,
        sleepFn: async (ms) => {
          sleeps.push(ms);
        },
      },
    );

    expect(calls).toBe(3);
    expect(result?.key).toBe("index.html");
    expect(sleeps).toEqual([12, 24]);
  });

  test("rethrows non-retryable errors immediately without sleeping", async () => {
    let calls = 0;
    const sleeps: number[] = [];
    const bucket = {
      put: async () => {
        calls++;
        throw new Error("Permission denied");
      },
    } as unknown as R2Bucket;

    await expect(
      putR2WithRetry(bucket, "index.html", "<html>x</html>", undefined, {
        baseDelaysMs: [10, 20],
        sleepFn: async (ms) => {
          sleeps.push(ms);
        },
      }),
    ).rejects.toThrow("Permission denied");

    expect(calls).toBe(1);
    expect(sleeps).toEqual([]);
  });

  test("rethrows after exhausting maxRetries on persistent 10058", async () => {
    let calls = 0;
    const sleeps: number[] = [];
    const bucket = {
      put: async () => {
        calls++;
        throw new Error(R2_10058_MSG);
      },
    } as unknown as R2Bucket;

    await expect(
      putR2WithRetry(bucket, "index.html", "<html>x</html>", undefined, {
        baseDelaysMs: [5, 10, 15, 20],
        randomFn: () => 0,
        sleepFn: async (ms) => {
          sleeps.push(ms);
        },
      }),
    ).rejects.toThrow(R2_10058_MSG);

    expect(calls).toBe(5);
    expect(sleeps).toEqual([5, 10, 15, 20]);
  });
});

describe("claimFinalizeLock", () => {
  test("returns false without calling put when lock already exists", async () => {
    let putCalls = 0;
    const bucket = {
      head: async () => ({ key: "lock" }) as R2Object,
      put: async () => {
        putCalls++;
        return { key: "lock" } as R2Object;
      },
    } as unknown as R2Bucket;

    expect(await claimFinalizeLock(bucket, "lock")).toBe(false);
    expect(putCalls).toBe(0);
  });

  test("returns false cleanly when put hits 10058 and another worker created the lock", async () => {
    let headCalls = 0;
    let putCalls = 0;
    const sleeps: number[] = [];
    const bucket = {
      head: async () => (++headCalls >= 2 ? ({ key: "lock" } as R2Object) : null),
      put: async () => {
        putCalls++;
        throw new Error(R2_10058_MSG);
      },
    } as unknown as R2Bucket;

    const claimed = await claimFinalizeLock(bucket, "lock", {
      baseDelayMs: 200,
      maxDelayMs: 400,
      randomFn: () => 0.5,
      sleepFn: async (ms) => {
        sleeps.push(ms);
      },
    });

    expect(claimed).toBe(false);
    expect(headCalls).toBe(2);
    expect(putCalls).toBe(1);
    expect(sleeps).toEqual([300]);
  });

  test("returns true when retry succeeds after transient 10058", async () => {
    let putCalls = 0;
    const sleeps: number[] = [];
    const bucket = {
      head: async () => null,
      put: async (key: string) => {
        if (++putCalls === 1) throw new Error(R2_10058_MSG);
        return { key, etag: "lock-etag" } as R2Object;
      },
    } as unknown as R2Bucket;

    const claimed = await claimFinalizeLock(bucket, "lock", {
      baseDelayMs: 200,
      maxDelayMs: 400,
      randomFn: () => 0,
      sleepFn: async (ms) => {
        sleeps.push(ms);
      },
    });

    expect(claimed).toBe(true);
    expect(putCalls).toBe(2);
    expect(sleeps).toEqual([200]);
  });
});

describe("writeMirrorSyncProgressIfAdvancing", () => {
  test("skips rapid (<900ms) non-terminal running updates", async () => {
    let putCalls = 0;
    const existing = makeProgressJob({ updatedAt: new Date(Date.now() - 200).toISOString() });
    const bucket = makeProgressBucket(existing, async () => {
      putCalls++;
      return { key: PROGRESS_KEY, etag: "etag-2" } as R2Object;
    });

    await writeMirrorSyncProgressIfAdvancing(
      bucket,
      makeProgressJob({ completed: 48, written: 48 }),
    );
    expect(putCalls).toBe(0);
  });

  test("swallows 10058 on non-terminal running update", async () => {
    let putCalls = 0;
    const existing = makeProgressJob({ updatedAt: new Date(Date.now() - 2000).toISOString() });
    const bucket = makeProgressBucket(existing, async () => {
      putCalls++;
      throw new Error(R2_10058_MSG);
    });

    await expect(
      writeMirrorSyncProgressIfAdvancing(bucket, makeProgressJob({ completed: 48, written: 48 })),
    ).resolves.toBeUndefined();
    expect(putCalls).toBe(1);
  });

  test("rethrows 10058 on terminal progress update", async () => {
    const existing = makeProgressJob({ updatedAt: new Date(Date.now() - 200).toISOString() });
    const bucket = makeProgressBucket(existing, async () => {
      throw new Error(R2_10058_MSG);
    });
    const terminal = makeProgressJob({
      status: "completed",
      completed: 100,
      written: 100,
      finishedAt: new Date().toISOString(),
    });

    await expect(writeMirrorSyncProgressIfAdvancing(bucket, terminal)).rejects.toThrow(
      R2_10058_MSG,
    );
  });
});

describe("renderPathToR2 retry integration", () => {
  test("succeeds when bucket.put throws 10058 once before succeeding", async () => {
    spies.push(
      spyOn(webHostMod, "handleSsrRequest").mockImplementation(
        async () =>
          new Response("<html>retried</html>", {
            status: 200,
            headers: { "Content-Type": "text/html; charset=utf-8" },
          }),
      ),
    );
    let putCalls = 0;
    const bucket = {
      put: async (key: string) => {
        if (++putCalls === 1) throw new Error(R2_10058_MSG);
        return { key, etag: "ok" } as R2Object;
      },
    } as unknown as R2Bucket;
    const env = {
      DB: { prepare: () => ({}), batch: async () => [] } as unknown as D1Database,
      SITE_ORIGIN: "https://blog.example.com",
    } as unknown as RinEnv;

    const key = await renderPathToR2(bucket, env, "https://blog.example.com", "/post/retry-test");
    expect(key).toBe("post/retry-test/index.html");
    expect(putCalls).toBe(2);
  });
});
