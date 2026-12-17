import type { UserDTO } from "@openrin/contracts";
import type { ServerPluginHost } from "./plugin-host.ts";
import type { ServerTiming } from "./timing.ts";

export interface RinEnv {
  DB: D1Database;
  ASSETS?: Fetcher;
  MEDIA_BUCKET?: R2Bucket;
  R2_BUCKET?: R2Bucket;
  R2?: R2Bucket;
  SITE_BUCKET?: R2Bucket;
  MIRROR_BUCKET?: R2Bucket;
  CF_ZONE_ID?: string;
  CF_API_TOKEN?: string;
  TASK_QUEUE?: Queue<unknown>;
  RIN_QUEUE?: Queue<unknown>;
  QUEUE?: Queue<unknown>;
  IMAGES?: ImagesBinding;
  CF_IMAGES?: ImagesBinding;
  RIN_IMAGES?: ImagesBinding;
  RATE_LIMITER?: RateLimit;
  RIN_RATE_LIMITER?: RateLimit;
  RATE_LIMIT?: RateLimit;
  AI?: Ai;
  WORKERS_AI?: Ai;
  RIN_AI?: Ai;
  ANALYTICS_ENGINE?: AnalyticsEngineDataset;
  ANALYTICS?: AnalyticsEngineDataset;
  RIN_ANALYTICS?: AnalyticsEngineDataset;
  AE?: AnalyticsEngineDataset;
  EMAIL?: SendEmail;
  SEND_EMAIL?: SendEmail;
  CF_EMAIL?: SendEmail;
  RIN_EMAIL?: SendEmail;
  JWT_SECRET?: string;
  RIN_DISABLE_EMBEDDED_ADMIN?: string;
  RIN_DISABLE_EDGE_CACHE?: string;
  RIN_FORCE_PLUGINS?: string;
  SITE_ORIGIN?: string;
}

export interface ServerVariables {
  db: D1Database;
  rawDb: D1Database;
  timing: ServerTiming;
  user: UserDTO | null;
  authMode: "cookie" | "bearer" | "pat" | null;
  sessionId: string | null;
  pluginHost?: ServerPluginHost;
}

export type ServerEnv = {
  Bindings: RinEnv;
  Variables: ServerVariables;
};
