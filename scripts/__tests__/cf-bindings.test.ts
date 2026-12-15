import { describe, expect, test } from "bun:test";
import {
  fetchRemoteWorkerBindings,
  mergeRemoteBindingsIntoWranglerConfig,
  type RemoteWorkerBinding,
} from "../cf-bindings.ts";

describe("Cloudflare remote binding preservation", () => {
  test("preserves Dashboard-added R2 bucket binding without clobbering DB or ASSETS", () => {
    const baseConfig = {
      name: "rin-next",
      keep_vars: true,
      d1_databases: [{ binding: "DB", database_name: "rin-next", database_id: "db-123" }],
      assets: { directory: "../client", binding: "ASSETS", run_worker_first: true },
    };

    const remoteBindings: RemoteWorkerBinding[] = [
      { type: "d1", name: "DB", id: "db-123" },
      { type: "assets", name: "ASSETS" },
      { type: "r2_bucket", name: "blobs", bucket_name: "rin-dev" },
    ];

    const { config, preserved } = mergeRemoteBindingsIntoWranglerConfig(baseConfig, remoteBindings);

    expect(preserved).toEqual(["r2_bucket:blobs"]);
    expect(config.r2_buckets).toEqual([{ binding: "blobs", bucket_name: "rin-dev" }]);
    expect(config.d1_databases).toEqual([
      { binding: "DB", database_name: "rin-next", database_id: "db-123" },
    ]);
    expect(config.assets).toEqual({
      directory: "../client",
      binding: "ASSETS",
      run_worker_first: true,
    });
  });

  test("preserves multiple binding types while skipping vars, secrets, and local duplicates", () => {
    const baseConfig = {
      name: "rin-next",
      d1_databases: [{ binding: "DB", database_id: "db-123" }],
      r2_buckets: [{ binding: "MEDIA_BUCKET", bucket_name: "local-media" }],
    };

    const remoteBindings: RemoteWorkerBinding[] = [
      { type: "plain_text", name: "PUBLIC_VAR", text: "abc" },
      { type: "json", name: "JSON_VAR", json: { a: 1 } },
      { type: "secret_text", name: "JWT_SECRET" },
      { type: "r2_bucket", name: "MEDIA_BUCKET", bucket_name: "remote-ignored" },
      { type: "r2_bucket", name: "blobs", bucket_name: "rin-dev", jurisdiction: "eu" },
      { type: "kv_namespace", name: "CACHE_KV", namespace_id: "kv-456" },
      { type: "queue", name: "TASK_QUEUE", queue_name: "rin-tasks", delivery_delay: 5 },
      { type: "d1", name: "EXTRA_DB", id: "db-999" },
      { type: "service", name: "AUTH_SVC", service: "auth-worker", environment: "production" },
      { type: "ai", name: "AI" },
      { type: "hyperdrive", name: "PG", id: "hd-1" },
      { type: "vectorize", name: "VEC", index_name: "posts-idx" },
      { type: "analytics_engine", name: "AE", dataset: "rin_events" },
      { type: "secrets_store_secret", name: "API_KEY", store_id: "st-1", secret_name: "key" },
      { type: "images", name: "IMAGES" },
      {
        type: "ratelimit",
        name: "RATE_LIMITER",
        namespace_id: "1001",
        simple: { limit: 60, period: 60 },
      },
    ];

    const { config, preserved } = mergeRemoteBindingsIntoWranglerConfig(baseConfig, remoteBindings);

    expect(preserved).toEqual([
      "r2_bucket:blobs",
      "kv_namespace:CACHE_KV",
      "queue:TASK_QUEUE",
      "d1:EXTRA_DB",
      "service:AUTH_SVC",
      "ai:AI",
      "hyperdrive:PG",
      "vectorize:VEC",
      "analytics_engine:AE",
      "secrets_store_secret:API_KEY",
      "images:IMAGES",
      "ratelimit:RATE_LIMITER",
    ]);

    expect(config.r2_buckets).toEqual([
      { binding: "MEDIA_BUCKET", bucket_name: "local-media" },
      { binding: "blobs", bucket_name: "rin-dev", jurisdiction: "eu" },
    ]);
    expect(config.kv_namespaces).toEqual([{ binding: "CACHE_KV", id: "kv-456" }]);
    expect(config.queues).toEqual({
      producers: [{ binding: "TASK_QUEUE", queue: "rin-tasks", delivery_delay: 5 }],
    });
    expect(config.d1_databases).toEqual([
      { binding: "DB", database_id: "db-123" },
      { binding: "EXTRA_DB", database_id: "db-999" },
    ]);
    expect(config.services).toEqual([
      { binding: "AUTH_SVC", service: "auth-worker", environment: "production" },
    ]);
    expect(config.ai).toEqual({ binding: "AI" });
    expect(config.hyperdrive).toEqual([{ binding: "PG", id: "hd-1" }]);
    expect(config.vectorize).toEqual([{ binding: "VEC", index_name: "posts-idx" }]);
    expect(config.analytics_engine_datasets).toEqual([{ binding: "AE", dataset: "rin_events" }]);
    expect(config.secrets_store_secrets).toEqual([
      { binding: "API_KEY", store_id: "st-1", secret_name: "key" },
    ]);
    expect(config.images).toEqual({ binding: "IMAGES" });
    expect(config.ratelimits).toEqual([
      { name: "RATE_LIMITER", namespace_id: "1001", simple: { limit: 60, period: 60 } },
    ]);
    expect(config.vars).toBeUndefined();
  });

  test("fetchRemoteWorkerBindings handles 200, 404, and network/HTTP errors gracefully", async () => {
    const okFetch = (async () =>
      new Response(
        JSON.stringify({
          success: true,
          result: {
            bindings: [{ type: "r2_bucket", name: "blobs", bucket_name: "rin-dev" }],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )) as unknown as typeof fetch;

    const okResult = await fetchRemoteWorkerBindings({
      accountId: "acc-1",
      apiToken: "tok-1",
      workerName: "rin-next",
      fetchImpl: okFetch,
    });
    expect(okResult).toEqual([{ type: "r2_bucket", name: "blobs", bucket_name: "rin-dev" }]);

    const notFoundFetch = (async () =>
      new Response("", { status: 404 })) as unknown as typeof fetch;
    const notFoundResult = await fetchRemoteWorkerBindings({
      accountId: "acc-1",
      apiToken: "tok-1",
      workerName: "new-worker",
      fetchImpl: notFoundFetch,
    });
    expect(notFoundResult).toEqual([]);

    const errorFetch = (async () => {
      throw new Error("network down");
    }) as unknown as typeof fetch;
    const errorResult = await fetchRemoteWorkerBindings({
      accountId: "acc-1",
      apiToken: "tok-1",
      workerName: "rin-next",
      fetchImpl: errorFetch,
    });
    expect(errorResult).toEqual([]);
  });
});
