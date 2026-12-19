export const BLOG_SETTING_KEYS = {
  MEDIA_COMPRESS_JOB: "media.compress_job",
  AI_TRANSLATE_JOB: "ai.translate_job",
  COMMENTS_CONFIG: "comments.config",
  FRIENDS_CONFIG: "friends.config",
  FRIENDS_NOTICE: "friends.notice",
  ANALYTICS_INSIGHTS_STATE: "analytics.insights.state",
} as const;

export interface StoredCommentsConfig {
  requireApproval: boolean;
  notifyOnReply: boolean;
  notifyOnApproval: boolean;
  cooldownSeconds: number;
  gravatarEnabled?: boolean;
  gravatarBaseUrl?: string;
}

export interface MirrorSyncJobDTO {
  status: "running" | "completed" | "failed";
  total: number;
  completed: number;
  written: number;
  deleted: number;
  purged: number;
  startedAt: string;
  updatedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  error?: string;
}

export interface MirrorStatusDTO {
  bound: boolean;
  bindingName: string | null;
  initialized: boolean;
  pageCount: number;
  epoch: number | null;
  siteOrigin: string | null;
  job?: MirrorSyncJobDTO | null;
  needsRebuild?: boolean;
  dirtyUpdatedAt?: string | null;
}

export interface MirrorSyncResponseDTO {
  ok: boolean;
  scope: string;
  written: number;
  deleted: number;
  purged: number;
  durationMs: number;
  skipped?: boolean;
  accepted?: boolean;
  background?: boolean;
  job?: MirrorSyncJobDTO | null;
}
