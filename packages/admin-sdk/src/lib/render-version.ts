import type { StaleRenderItemDTO, StaleRendersResponse } from "@openrin/contracts";
import type { TranslateFn } from "@openrin/i18n";
import { RENDER_VERSION } from "@openrin/markdown/types";
import { toast } from "@openrin/ui";
import { reactive } from "vue";
import { coreApi } from "./core-api.ts";
import { apiRequest, mutateJson } from "./http.ts";
import { toastApiError } from "./ui-utils.ts";

export { RENDER_VERSION };

const DISMISS_KEY = `rin-render-upgrade-dismissed-v${RENDER_VERSION}`;

export const renderVersionState = reactive({
  checked: false,
  loading: false,
  items: [] as StaleRenderItemDTO[],
  outdatedCount: 0,
  fallbackCount: 0,
  minCachedVersion: null as number | null,
  rerendering: false,
  progressDone: 0,
  progressTotal: 0,
  promptOpen: false,
});

export function isTranslationVersionOutdated(renderVersion: number): boolean {
  return renderVersion < RENDER_VERSION;
}

export function isTranslationStale(tr: { renderVersion: number; renderMode: string }): boolean {
  return tr.renderMode !== "browser-full" || tr.renderVersion < RENDER_VERSION;
}

function isPromptDismissed(): boolean {
  try {
    return sessionStorage.getItem(DISMISS_KEY) === "1";
  } catch {
    return false;
  }
}

export function dismissRenderUpgradePrompt(): void {
  renderVersionState.promptOpen = false;
  try {
    sessionStorage.setItem(DISMISS_KEY, "1");
  } catch {
    // Ignore storage errors
  }
}

export function openRenderUpgradePrompt(): void {
  renderVersionState.promptOpen = true;
}

let inflightCheck: Promise<void> | null = null;

export async function checkStaleRenders(options?: {
  force?: boolean;
  autoPrompt?: boolean;
}): Promise<void> {
  if (renderVersionState.checked && !options?.force) {
    if (options?.autoPrompt && renderVersionState.outdatedCount > 0 && !isPromptDismissed()) {
      renderVersionState.promptOpen = true;
    }
    return;
  }
  if (inflightCheck && !options?.force) {
    await inflightCheck;
    return;
  }

  renderVersionState.loading = true;
  inflightCheck = (async () => {
    try {
      const res = await coreApi.listStaleRenders(RENDER_VERSION, { summaryOnly: true });
      renderVersionState.items = res.items;
      renderVersionState.outdatedCount = res.outdatedCount;
      renderVersionState.fallbackCount = res.fallbackCount;
      renderVersionState.minCachedVersion = res.minCachedVersion;
      renderVersionState.checked = true;
      if (options?.autoPrompt && res.outdatedCount > 0 && !isPromptDismissed()) {
        renderVersionState.promptOpen = true;
      }
    } catch {
      // Ignore background check failures when unauthenticated or offline
    } finally {
      renderVersionState.loading = false;
      inflightCheck = null;
    }
  })();

  await inflightCheck;
}

export async function runBatchRerender(
  t: TranslateFn,
  options?: { entryIds?: readonly number[]; onComplete?: () => Promise<void> | void },
): Promise<number> {
  if (renderVersionState.rerendering) return 0;
  renderVersionState.rerendering = true;
  renderVersionState.progressDone = 0;
  renderVersionState.progressTotal = 0;

  let fetchedItems: StaleRenderItemDTO[] | null = null;
  const updatedKeys = new Set<string>();
  const applyRemainingState = (remaining: StaleRenderItemDTO[]) => {
    const outdated = remaining.filter((item) => item.renderVersion < RENDER_VERSION);
    renderVersionState.items = remaining;
    renderVersionState.outdatedCount = outdated.length;
    renderVersionState.fallbackCount = remaining.filter(
      (item) => item.renderMode === "edge-fallback",
    ).length;
    renderVersionState.minCachedVersion =
      outdated.length > 0 ? Math.min(...outdated.map((item) => item.renderVersion)) : null;
    if (remaining.length === 0) {
      renderVersionState.promptOpen = false;
    }
  };

  try {
    const res = await apiRequest<StaleRendersResponse>(
      `/api/v1/admin/entries/stale-renders?targetVersion=${RENDER_VERSION}`,
    );
    fetchedItems = res.items;
    const scopedIdSet = options?.entryIds?.length ? new Set(options.entryIds) : null;
    const stale = scopedIdSet
      ? res.items.filter((item) => scopedIdSet.has(item.entryId))
      : res.items;

    if (stale.length === 0) {
      if (!scopedIdSet) {
        applyRemainingState([]);
      }
      toast.info(t("adminEntries.allUpToDate"));
      return 0;
    }

    renderVersionState.progressTotal = stale.length;
    const { compileMarkdownInBrowser } = await import("./markdown-renderer.ts");
    let count = 0;

    for (const item of stale) {
      const compiled = await compileMarkdownInBrowser(item.contentMd);
      await mutateJson(
        "PATCH",
        `/api/v1/admin/entries/${item.entryId}/translations/${encodeURIComponent(item.locale)}/render`,
        {
          renderedHtml: compiled.renderedHtml,
          toc: compiled.toc,
          features: compiled.features,
          renderVersion: RENDER_VERSION,
          renderMode: "browser-full",
        },
        ["/api/v1/admin/entries"],
      );
      updatedKeys.add(`${item.entryId}:${item.locale}`);
      count += 1;
      renderVersionState.progressDone = count;
    }

    const remaining = scopedIdSet
      ? res.items.filter((item) => !updatedKeys.has(`${item.entryId}:${item.locale}`))
      : [];
    applyRemainingState(remaining);
    toast.success(t("adminEntries.rerenderDone", { count }));
    await options?.onComplete?.();
    return count;
  } catch (err) {
    if (fetchedItems && updatedKeys.size > 0) {
      applyRemainingState(
        fetchedItems.filter((item) => !updatedKeys.has(`${item.entryId}:${item.locale}`)),
      );
    }
    toastApiError(err, t("adminEntries.rerenderFailed"));
    return 0;
  } finally {
    renderVersionState.rerendering = false;
  }
}
