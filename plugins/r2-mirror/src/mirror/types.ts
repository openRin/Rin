export const MANIFEST_KEY = "_rin_mirror_manifest.json";
export const PROGRESS_KEY = "_rin_mirror_progress.json";
export const MIRROR_DIRTY_KEY = "_rin_mirror_dirty.json";
export const DEPLOY_NONCE_KEY = "_rin_mirror_deploy_nonce.json";
export const ASSETS_HASH_KEY = "_rin_mirror_assets_hash.json";
export const DEPLOY_NONCE_HEADER = "X-Rin-Deploy-Nonce";
export const JOB_PLAN_PREFIX = "_rin_mirror_job_";
export const MIRROR_BATCH_SIZE = 6;
export const CONCURRENCY = 6;
export const PUBLISHED_SQL =
  "status = 'published' AND (published_at IS NULL OR published_at <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))";

export interface MirrorSyncResult {
  [key: string]: unknown;
  ok: true;
  scope: string;
  written: number;
  deleted: number;
  purged: number;
  durationMs: number;
  skipped?: boolean;
}

export interface MirrorMutationHint {
  scope: "none" | "entry" | "comment" | "moments" | "friends" | "full";
  entryId?: number;
  entryIds?: number[];
}

export interface MirrorManifest {
  epoch: number;
  keys: string[];
  entryKeys: Record<string, string[]>;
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
}

export interface MirrorJobPlan {
  jobId: string;
  scope: string;
  startedAt: string;
  epoch: number;
  pathsToWrite: string[];
  keysToDelete: string[];
  writtenKeys: string[];
  baseKeys: string[];
  entryKeys: Record<string, string[]>;
}
