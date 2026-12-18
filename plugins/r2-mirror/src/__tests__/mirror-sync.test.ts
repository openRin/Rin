import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { getAdminPluginHost, onApiResponse, refreshSystemNotices } from "@openrin/admin-runtime";
import { toast } from "@openrin/ui";
import {
  loadMirrorStatus,
  markMirrorNeedsRebuild,
  resetMirrorSyncForTest,
  setInitialMirrorStatus,
  useMirrorSync,
} from "../admin/use-mirror-sync.ts";

const spies: Array<{ mockRestore: () => void }> = [];

afterEach(() => {
  for (const spy of spies.splice(0)) {
    spy.mockRestore();
  }
  resetMirrorSyncForTest();
});

describe("r2-mirror sync", () => {
  test("markMirrorNeedsRebuild sets needsRebuild once and deduplicates repeated toasts", () => {
    const toastSpy = spyOn(toast, "info").mockImplementation(() => "" as never);
    spies.push(toastSpy);

    setInitialMirrorStatus({
      bound: true,
      bindingName: "SITE_BUCKET",
      initialized: false,
      pageCount: 0,
      epoch: 1,
      siteOrigin: "https://blog.example",
      job: null,
    });
    markMirrorNeedsRebuild();
    expect(useMirrorSync().mirrorStatus.value?.needsRebuild).toBeUndefined();
    expect(toastSpy).toHaveBeenCalledTimes(0);

    setInitialMirrorStatus({
      bound: true,
      bindingName: "SITE_BUCKET",
      initialized: true,
      pageCount: 5,
      epoch: 2,
      siteOrigin: "https://blog.example",
      job: null,
      needsRebuild: false,
    });
    markMirrorNeedsRebuild();
    markMirrorNeedsRebuild();
    expect(useMirrorSync().mirrorStatus.value?.needsRebuild).toBe(true);
    expect(toastSpy).toHaveBeenCalledTimes(1);
  });

  test("admin:refresh-notices triggers loadMirrorStatus only for admins", async () => {
    let mirrorCalls = 0;
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/api/v1/admin/mirror/status")) {
        mirrorCalls += 1;
        return new Response(
          JSON.stringify({
            bound: true,
            bindingName: "SITE_BUCKET",
            initialized: false,
            pageCount: 0,
            epoch: 1,
            siteOrigin: "https://blog.example",
            job: null,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ applied: [], pending: ["0004_extra.sql"], total: 1 }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch);
    spies.push(fetchSpy);

    const disposeNotice = getAdminPluginHost().kernel.events.on(
      "admin:refresh-notices",
      async ({ isAdmin, force }) => {
        if (isAdmin) await loadMirrorStatus(force);
      },
    );
    const disposeResp = onApiResponse((res) => {
      if (res.headers.get("X-Rin-Mirror-Rebuild-Required") === "1") {
        markMirrorNeedsRebuild();
      }
    });

    try {
      await refreshSystemNotices(false, true);
      expect(mirrorCalls).toBe(0);

      await refreshSystemNotices(true, true);
      expect(mirrorCalls).toBe(1);
      expect(useMirrorSync().mirrorStatus.value?.initialized).toBe(false);
    } finally {
      disposeNotice();
      disposeResp();
    }
  });
});
