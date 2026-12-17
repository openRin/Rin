import type { RinEnv } from "@openrin/server";

export type MirrorSyncHandler = (
  origin: string,
  env: RinEnv,
  options?: { background?: boolean },
) => Promise<Record<string, unknown>>;

declare module "@openrin/plugin-kernel/types" {
  interface Services {
    mirrorSync?: MirrorSyncHandler;
  }
}
