import type { RinEnv } from "@openrin/server";
import { resolveMirrorBucket } from "@openrin/server/bindings";
import {
  normalizePageInputDepTags,
  PAGE_INPUT_DEPS_R2_KEY,
  type PageInputDepsEntry,
  syncPageInputDepsInR2,
} from "@openrin/server/input-provenance";
import { findActiveJobByDedupeKey } from "@openrin/server/task-manager";
import { assertWorkerAssetsFresh, getWorkerAssetManifestHash } from "./asset-fingerprint.ts";
import { collectPurgeUrls, filterKeyGroups, r2KeyToPublicPath } from "./paths.ts";
import type { PreparedMirrorPlan } from "./plan.ts";
import { isR2RateLimitError } from "./r2-retry.ts";
import { emptyRenderBatch, type RenderBatchResult, runBounded } from "./render.ts";
import {
  clearMirrorDirty,
  deleteR2KeysBulk,
  purgeCloudflareZoneUrls,
  readMirrorJson,
  readMirrorManifest,
  writeMirrorJson,
  writeMirrorManifest,
} from "./storage.ts";
import { finishMirrorTaskIfLive, isMirrorTaskSuperseded } from "./task-job-sync.ts";
import {
  ASSETS_HASH_KEY,
  CONCURRENCY,
  type MirrorChunkReceipt,
  type MirrorJobPlan,
  type MirrorRenderBatchPayload,
  mirrorJobChunkKey,
  mirrorJobFinalizeLockKey,
  mirrorJobPlanKey,
} from "./types.ts";

export async function claimFinalizeLock(
  bucket: R2Bucket,
  key: string,
  options: {
    baseDelayMs?: number;
    maxDelayMs?: number;
    randomFn?: () => number;
    sleepFn?: (ms: number) => Promise<void>;
  } = {},
) {
  const claim = async () => {
    if (await bucket.head(key)) return false;
    return Boolean(await bucket.put(key, "1", { onlyIf: { etagDoesNotMatch: "*" } }));
  };
  try {
    return await claim();
  } catch (err) {
    if (!isR2RateLimitError(err)) throw err;
    const {
      baseDelayMs = 200,
      maxDelayMs = 400,
      randomFn = Math.random,
      sleepFn = (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
    } = options;
    await sleepFn(Math.round(baseDelayMs + randomFn() * (maxDelayMs - baseDelayMs)));
    return claim();
  }
}

export function mergeMirrorKeys(
  baseKeys: string[],
  writtenKeys: string[],
  unchangedKeys: string[],
  failedKeys: string[],
  prevKeys: string[],
  keysToDelete: string[],
) {
  const finalSet = new Set([...baseKeys, ...writtenKeys, ...unchangedKeys]);
  if (failedKeys.length) {
    const previous = new Set(prevKeys);
    for (const key of failedKeys) if (previous.has(key)) finalSet.add(key);
  }
  for (const key of keysToDelete) finalSet.delete(key);
  return [...finalSet].sort();
}

type FinalizeOptions = Pick<
  MirrorRenderBatchPayload,
  "trackProgress" | "taskJobId" | "taskGeneration" | "deployAssetsFingerprint"
> &
  Pick<MirrorJobPlan, "startedAt"> &
  Partial<Omit<RenderBatchResult, "writtenKeys">>;

function hasMirrorDepsDiff(
  existingByPath: Record<string, string[]>,
  depEntries: readonly PageInputDepsEntry[],
): boolean {
  for (const entry of depEntries) {
    const path = entry.path.trim();
    if (!path) continue;
    const normalized = normalizePageInputDepTags(entry.tags).sort();
    const prev = existingByPath[path];
    if (normalized.length === 0) {
      if (prev !== undefined) return true;
      continue;
    }
    if (!prev || prev.length !== normalized.length) return true;
    for (let i = 0; i < normalized.length; i += 1) {
      if (prev[i] !== normalized[i]) return true;
    }
  }
  return false;
}

export async function finalizeSmallMirrorPlan(
  bucket: R2Bucket,
  env: RinEnv,
  origin: string,
  plan: PreparedMirrorPlan | MirrorJobPlan,
  writtenKeys: string[],
  outcome: FinalizeOptions,
) {
  const {
    unchangedKeys = [],
    failedKeys = [],
    goneKeys = [],
    depEntries = [],
    startedAt,
    taskJobId,
    taskGeneration,
  } = outcome;
  const deleted = new Set([...plan.keysToDelete, ...goneKeys]);
  const allKeysToDelete = [...deleted];
  // Older full plans didn't carry the prior manifest. Only a failed render needs it.
  const fallback =
    failedKeys.length && plan.scope === "full" && !plan.prevKeys
      ? await readMirrorManifest(bucket)
      : null;
  const keys = mergeMirrorKeys(
    plan.baseKeys,
    writtenKeys,
    unchangedKeys,
    failedKeys,
    plan.prevKeys ?? fallback?.keys ?? plan.baseKeys,
    allKeysToDelete,
  );
  const live = deleted.size || failedKeys.length ? new Set(keys) : null;
  const survivingGroups = (groups?: Record<string, string[]>) =>
    live ? filterKeyGroups(groups, (key) => live.has(key)) : groups;
  const hashes = { ...(plan.prevHashes ?? fallback?.hashes), ...outcome.hashes };
  for (const key of allKeysToDelete) delete hashes[key];

  if (await isMirrorTaskSuperseded(env.DB, taskJobId, taskGeneration)) {
    return { skipped: true, deleted: 0, purged: 0, durationMs: 0 };
  }
  await deleteR2KeysBulk(bucket, allKeysToDelete);
  if (plan.resetDeps && plan.scope === "full") {
    // Replacing corrupt state must also discard malformed rows outside the new inventory.
    const byPath = Object.fromEntries(
      depEntries
        .map(({ path, tags }) => [path, normalizePageInputDepTags(tags).sort()] as const)
        .filter(([, tags]) => tags.length),
    );
    await writeMirrorJson(bucket, PAGE_INPUT_DEPS_R2_KEY, { version: 1, byPath });
  } else if (depEntries.length || allKeysToDelete.length) {
    const existingDeps = "depsByPath" in plan ? plan.depsByPath : undefined;
    const skipDepsSync =
      allKeysToDelete.length === 0 &&
      Boolean(existingDeps) &&
      !hasMirrorDepsDiff(existingDeps!, depEntries);
    if (!skipDepsSync) {
      const deletedPaths = new Set<string>();
      for (const key of allKeysToDelete) {
        const publicPath = r2KeyToPublicPath(key);
        deletedPaths.add(publicPath);
        if (/^\/[a-z]{2}(?:-[a-z]{2})?$/i.test(publicPath)) deletedPaths.add(`${publicPath}/`);
      }
      await syncPageInputDepsInR2(bucket, depEntries, [...deletedPaths]);
    }
  }
  const workerAssetsHash = await getWorkerAssetManifestHash();
  const prevAssetsHash = "prevAssetsHash" in plan ? plan.prevAssetsHash : undefined;
  const fullClean = plan.scope === "full" && !failedKeys.length;
  const assetsHash = fullClean ? (workerAssetsHash ?? prevAssetsHash) : prevAssetsHash;
  await writeMirrorManifest(bucket, {
    epoch: plan.epoch,
    ...(assetsHash ? { assetsHash } : {}),
    keys,
    hashes,
    entryKeys: survivingGroups(plan.entryKeys),
    pluginKeys: survivingGroups(plan.pluginKeys),
  });
  const purged = await purgeCloudflareZoneUrls(
    env,
    collectPurgeUrls(origin, [...writtenKeys, ...allKeysToDelete]),
  );
  if (fullClean) {
    const fingerprint =
      outcome.deployAssetsFingerprint ??
      ("deployAssetsFingerprint" in plan ? plan.deployAssetsFingerprint : undefined);
    if (fingerprint || workerAssetsHash) {
      await writeMirrorJson(bucket, ASSETS_HASH_KEY, {
        hash: fingerprint ?? workerAssetsHash,
        ...(workerAssetsHash ? { manifestHash: workerAssetsHash } : {}),
        updatedAt: new Date().toISOString(),
      });
    }
    let supersededByNewer = false;
    if (env.DB) {
      const activeFull = await findActiveJobByDedupeKey(env.DB, "mirror:full");
      if (
        activeFull &&
        (activeFull.status === "scheduled" || activeFull.status === "queued") &&
        (!taskJobId ||
          activeFull.id !== taskJobId ||
          (taskGeneration !== undefined && activeFull.generation > taskGeneration))
      ) {
        supersededByNewer = true;
      }
    }
    if (!supersededByNewer) await clearMirrorDirty(bucket, startedAt);
  }
  const stats = {
    deleted: allKeysToDelete.length,
    purged,
    durationMs: Math.max(0, Date.now() - Date.parse(startedAt)),
  };
  if ("absorbedJobs" in plan) {
    for (const job of plan.absorbedJobs ?? []) {
      await finishMirrorTaskIfLive(
        env.DB,
        job.id,
        job.generation,
        failedKeys.length ? "failed" : "completed",
      );
    }
  }
  await finishMirrorTaskIfLive(
    env.DB,
    taskJobId,
    taskGeneration,
    failedKeys.length ? "failed" : "completed",
    {
      error: failedKeys.length ? `Failed to render ${failedKeys.length} mirror pages` : undefined,
      metaPatch: {
        ...stats,
        written: writtenKeys.length,
        unchanged: unchangedKeys.length,
        failed: failedKeys.length,
      },
    },
  );
  return stats;
}

export async function processMirrorFinalize(
  env: RinEnv,
  data: MirrorRenderBatchPayload,
): Promise<void> {
  const mirror = resolveMirrorBucket(env);
  if (!mirror) return;
  const { bucket } = mirror;
  const { jobId, origin } = data;
  const planKey = mirrorJobPlanKey(jobId);
  const plan = await readMirrorJson<MirrorJobPlan>(bucket, planKey);
  if (!plan) return;
  await assertWorkerAssetsFresh(plan.expectedAssetsHash);
  if (plan.taskJobId && data.taskJobId && plan.taskJobId !== data.taskJobId) return;
  if (
    plan.taskGeneration !== undefined &&
    data.taskGeneration !== undefined &&
    plan.taskGeneration !== data.taskGeneration
  )
    return;
  const taskJobId = plan.taskJobId ?? data.taskJobId;
  const taskGeneration = plan.taskGeneration ?? data.taskGeneration;
  const receipts = Array.from({ length: plan.totalChunks ?? 0 }, (_, i) =>
    mirrorJobChunkKey(jobId, i),
  );
  if (!(await isMirrorTaskSuperseded(env.DB, taskJobId, taskGeneration))) {
    const outcome = emptyRenderBatch();
    outcome.writtenKeys = plan.writtenKeys;
    outcome.failedKeys = plan.failedKeys ?? [];
    await runBounded(receipts, CONCURRENCY, async (key) => {
      const receipt = await readMirrorJson<MirrorChunkReceipt>(bucket, key);
      if (!receipt) throw new Error(`Missing mirror chunk receipt: ${key}`);
      outcome.writtenKeys.push(...receipt.writtenKeys);
      outcome.unchangedKeys.push(...(receipt.unchangedKeys ?? []));
      outcome.failedKeys.push(...(receipt.failedKeys ?? []));
      outcome.goneKeys.push(...(receipt.goneKeys ?? []));
      outcome.depEntries.push(...(receipt.depEntries ?? []));
      Object.assign(outcome.hashes, receipt.hashes);
    });
    await finalizeSmallMirrorPlan(bucket, env, origin, plan, outcome.writtenKeys, {
      ...outcome,
      startedAt: plan.startedAt,
      trackProgress: data.trackProgress,
      taskJobId,
      taskGeneration,
    });
  }
  await deleteR2KeysBulk(bucket, [planKey, ...receipts, mirrorJobFinalizeLockKey(jobId)]);
}
