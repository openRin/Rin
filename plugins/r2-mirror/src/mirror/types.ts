import type { PublicSiteConfig, R2CacheConfig } from "@openrin/contracts";
import type { RinEnv } from "@openrin/server";
import type { PageInputDepsEntry } from "@openrin/server/input-provenance";
import type { BackgroundTaskJobEnvelope } from "@openrin/server/task-queue";

export const MANIFEST_KEY = "_rin_mirror_manifest.json";
export const SUMMARY_KEY = "_rin_mirror_summary.json";
export const MIRROR_DIRTY_KEY = "_rin_mirror_dirty.json";
export const DEPLOY_NONCE_KEY = "_rin_mirror_deploy_nonce.json";
export const ASSETS_HASH_KEY = "_rin_mirror_assets_hash.json";
export const DEPLOY_NONCE_HEADER = "X-Rin-Deploy-Nonce";
export const DEPLOY_ASSETS_HASH_HEADER = "X-Rin-Deploy-Assets-Hash";
export const DEPLOY_FINGERPRINT_HEADER = "X-Rin-Deploy-Fingerprint";
const JOB_PLAN_PREFIX = "_rin_mirror_job_";
export const MIRROR_BATCH_SIZE = 6;
export const CONCURRENCY = 4;
export const MIRROR_DEBOUNCE_FULL_SECONDS = 20;
export const MIRROR_DEBOUNCE_PLUGIN_SECONDS = 15;
export const MIRROR_DEBOUNCE_DEPS_SECONDS = 5;
export const PUBLISHED_SQL =
  "status = 'published' AND (published_at IS NULL OR published_at <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))";

export function resolveMirrorBatchSize(env?: RinEnv): number {
  const raw = (env as Record<string, unknown> | undefined)?.RIN_MIRROR_BATCH_SIZE;
  if (raw === undefined || raw === null || raw === "") return MIRROR_BATCH_SIZE;
  const parsed = Number.parseInt(String(raw), 10);
  if (!Number.isFinite(parsed)) return MIRROR_BATCH_SIZE;
  return Math.max(2, Math.min(32, parsed));
}

export function mirrorJobPlanKey(jobId: string): string {
  return `${JOB_PLAN_PREFIX}${jobId}.json`;
}

export function mirrorJobFinalizeLockKey(jobId: string): string {
  return `${JOB_PLAN_PREFIX}${jobId}_finalize.lock`;
}

export function mirrorJobChunkPrefix(jobId: string): string {
  return `${JOB_PLAN_PREFIX}${jobId}/chunk-`;
}

export function mirrorJobChunkKey(jobId: string, chunkIndex: number): string {
  return `${mirrorJobChunkPrefix(jobId)}${String(chunkIndex).padStart(4, "0")}.json`;
}

export interface MirrorSyncResult {
  [key: string]: unknown;
  ok: true;
  scope: string;
  written: number;
  unchanged?: number;
  failed?: number;
  deleted: number;
  purged: number;
  durationMs: number;
  skipped?: boolean;
}

export interface MirrorMutationHint {
  scope: "full" | "deps";
  tier?: "hot" | "tail" | "full";
  paths?: string[];
  structuralTables?: string[];
  targets?: string[];
}

export interface MirrorManifest {
  epoch: number;
  assetsHash?: string;
  keys: string[];
  entryKeys?: Record<string, string[]>;
  pluginKeys?: Record<string, string[]>;
  hashes?: Record<string, string>;
}

export interface MirrorSummary {
  epoch: number;
  assetsHash?: string;
  pageCount: number;
  updatedAt: string;
}

export interface MirrorDirtyMarker {
  dirty: true;
  updatedAt: string;
  reason?: string;
}

export interface PublishedEntryRow {
  id: number;
  slug: string;
  type: "post" | "page";
  listed: number;
  locales?: string | null;
  category_id?: number | null;
  published_at?: string | null;
  updated_at?: string | null;
}

export interface MirrorJobPlan {
  resetDeps?: boolean;
  absorbedJobs?: BackgroundTaskJobEnvelope[];
  jobId: string;
  scope: string;
  startedAt: string;
  epoch: number;
  expectedAssetsHash?: string;
  deployAssetsFingerprint?: string;
  prevAssetsHash?: string;
  pathsToWrite: string[];
  keysToDelete: string[];
  writtenKeys: string[];
  failedKeys?: string[]; // Accumulated by legacy offset jobs.
  baseKeys: string[];
  prevKeys?: string[];
  entryKeys?: Record<string, string[]>;
  pluginKeys?: Record<string, string[]>;
  prevHashes?: Record<string, string>;
  r2Cache?: R2CacheConfig;
  totalChunks?: number;
  totalPaths?: number;
  initialWrittenCount?: number;
  taskJobId?: string;
  taskGeneration?: number;
}

export interface MirrorChunkReceipt {
  chunkIndex: number;
  writtenKeys: string[];
  unchangedKeys?: string[];
  failedKeys?: string[];
  goneKeys?: string[];
  hashes?: Record<string, string>;
  depEntries?: PageInputDepsEntry[];
  processed: number;
}

export interface MirrorRenderBatchPayload {
  preloadedSite?: PublicSiteConfig;
  jobId: string;
  origin: string;
  chunkIndex?: number;
  totalChunks?: number;
  paths?: string[];
  prevHashes?: Record<string, string>;
  totalPaths?: number;
  initialOffset?: number;
  startedAt?: string;
  expectedAssetsHash?: string;
  deployAssetsFingerprint?: string;
  r2Cache?: R2CacheConfig;
  offset?: number;
  d1Bookmark?: string;
  trackProgress?: boolean;
  taskJobId?: string;
  taskGeneration?: number;
}
