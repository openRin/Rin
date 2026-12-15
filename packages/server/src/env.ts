import type { UserDTO } from "@rin/contracts";
import type { RinDatabase } from "@rin/db";
import type { ServerTiming } from "./timing.ts";

export interface RinEnv {
  DB: D1Database;
  ASSETS?: Fetcher;
  MEDIA_BUCKET?: R2Bucket;
  R2_BUCKET?: R2Bucket;
  R2?: R2Bucket;
  TASK_QUEUE?: Queue<unknown>;
  JWT_SECRET?: string;
  RIN_DISABLE_EMBEDDED_ADMIN?: string;
}

export interface ServerVariables {
  db: RinDatabase;
  rawDb: D1Database;
  timing: ServerTiming;
  user: UserDTO | null;
  authMode: "cookie" | "bearer" | "pat" | null;
  sessionId: string | null;
}

export type ServerEnv = {
  Bindings: RinEnv;
  Variables: ServerVariables;
};
