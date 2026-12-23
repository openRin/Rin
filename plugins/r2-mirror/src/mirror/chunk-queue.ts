import type { RinEnv } from "@openrin/server";
import { resolveTaskQueue } from "@openrin/server/bindings";
import { syncPageInputDepsInR2 } from "@openrin/server/input-provenance";
import { FEED_OR_META_PATH_RE } from "./paths.ts";
import type { PreparedMirrorPlan } from "./plan.ts";
import { renderBatchToR2Detailed, runBounded } from "./render.ts";
import { readMirrorJson, writeMirrorJson } from "./storage.ts";
import { isMirrorTaskSuperseded } from "./task-job-sync.ts";
import {
  CONCURRENCY,
  type MirrorJobPlan,
  type MirrorRenderBatchPayload,
  mirrorJobPlanKey,
  resolveMirrorBatchSize,
} from "./types.ts";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// Allow feed fan-out alongside the normal HTML batch, without raising
// the HTML ceiling or overriding a configured Worker cap.
export function canRenderInline(env: RinEnv, plan: PreparedMirrorPlan, size: number) {
  const paths = plan.pathsToWrite;
  if (paths.length <= size) return true;
  return (
    plan.scope === "deps" &&
    !("RIN_MIRROR_BATCH_SIZE" in env) &&
    paths.length <= 12 &&
    paths.filter((path) => !FEED_OR_META_PATH_RE.test(path)).length <= size
  );
}

// Cloudflare enforces both count and byte limits per sendBatch.
function* queueBatches(messages: { body: unknown }[]) {
  const encoder = new TextEncoder();
  let batch: typeof messages = [];
  let bytes = 0;
  for (const message of messages) {
    const size = encoder.encode(JSON.stringify(message.body)).byteLength + 128;
    if (batch.length && (batch.length === 100 || bytes + size > 250_000)) {
      yield batch;
      batch = [];
      bytes = 0;
    }
    batch.push(message);
    bytes += size;
  }
  if (batch.length) yield batch;
}

export async function enqueueChunks(
  queue: Queue<unknown>,
  messages: { body: unknown }[],
  delay: number,
) {
  async function retry(send: () => Promise<unknown>) {
    try {
      await send();
    } catch {
      if (delay) await sleep(delay);
      await send();
    }
  }
  for (const batch of queueBatches(messages)) {
    if (queue.sendBatch) {
      try {
        await retry(() => queue.sendBatch(batch));
        continue;
      } catch (err) {
        console.warn("[mirror] Falling back to individual queue sends", err);
      }
    }
    await runBounded(batch, CONCURRENCY, ({ body }) => retry(() => queue.send(body)));
  }
}

export async function processLegacyBatch(
  bucket: R2Bucket,
  env: RinEnv,
  data: MirrorRenderBatchPayload,
) {
  const queue = resolveTaskQueue(env);
  if (!queue) return;
  const key = mirrorJobPlanKey(data.jobId);
  const plan = await readMirrorJson<MirrorJobPlan>(bucket, key);
  if (!plan) return;
  if (await isMirrorTaskSuperseded(env.DB, plan.taskJobId, plan.taskGeneration)) return;
  const offset = data.offset ?? 0;
  const paths = plan.pathsToWrite.slice(offset, offset + resolveMirrorBatchSize(env));
  const result = await renderBatchToR2Detailed(
    bucket,
    env,
    data.origin,
    paths,
    data.d1Bookmark,
    plan.r2Cache,
    undefined,
    plan.prevHashes,
    plan,
  );
  if (await isMirrorTaskSuperseded(env.DB, plan.taskJobId, plan.taskGeneration)) return;
  if (result.depEntries.length) await syncPageInputDepsInR2(bucket, result.depEntries);
  plan.writtenKeys.push(...result.writtenKeys, ...result.unchangedKeys);
  plan.keysToDelete.push(...(result.goneKeys ?? []));
  plan.failedKeys ??= [];
  plan.failedKeys.push(...result.failedKeys);
  plan.prevHashes = { ...plan.prevHashes, ...result.hashes };
  await writeMirrorJson(bucket, key, plan);
  const next = offset + paths.length;
  await queue.binding.send(
    next < plan.pathsToWrite.length
      ? { type: "mirror:render-batch", data: { ...data, offset: next } }
      : { type: "mirror:finalize", data },
  );
}
