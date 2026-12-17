import type { RinEnv } from "@openrin/server";
import { createPublicMetaApp } from "@openrin/server/meta";

let metaApp: ReturnType<typeof createPublicMetaApp> | null = null;

export async function handleMetaRequest(
  request: Request,
  env: RinEnv,
  ctx?: ExecutionContext,
): Promise<Response> {
  if (!metaApp) {
    metaApp = createPublicMetaApp();
  }
  return metaApp.fetch(request, env, ctx);
}
