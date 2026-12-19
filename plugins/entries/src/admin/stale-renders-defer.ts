import { cachedGet, isModuleEnabled, sessionState } from "@openrin/admin-runtime";

const MIRROR_STATUS_PATH = "/api/v1/admin/mirror/status";
const MIRROR_STATUS_CACHE_TTL_MS = 20_000;

export async function shouldDeferStaleRendersToMirror(): Promise<boolean> {
  if (sessionState.user?.role !== "admin" || !isModuleEnabled("r2-mirror")) {
    return false;
  }
  try {
    const mirror = await cachedGet<{ bound?: boolean }>(
      MIRROR_STATUS_PATH,
      false,
      MIRROR_STATUS_CACHE_TTL_MS,
    );
    return mirror?.bound === true;
  } catch {
    return false;
  }
}
