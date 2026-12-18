<script setup lang="ts">
import { toastApiError, useAdminI18n } from "@openrin/admin-runtime";
import type { StaleRenderItemDTO } from "@openrin/blog-core/contracts";
import { renderMarkdownBrowser } from "@openrin/markdown/browser";
import { RinButton, RinCallout, RinColumn, RinProgress, RinRow, toast } from "@openrin/ui";
import { RefreshCw, Sparkles } from "lucide-vue-next";
import { computed, onMounted, ref } from "vue";
import { entriesApi } from "./api.ts";

const PAGE_LIMIT = 50;
const CONCURRENCY = 3;

const { t } = useAdminI18n();

const staleCount = ref(0);
const running = ref(false);
const done = ref(0);
const total = ref(0);

const percent = computed(() =>
  total.value > 0 ? Math.min(100, Math.round((done.value / total.value) * 100)) : 0,
);

async function refreshSummary(): Promise<void> {
  try {
    const res = await entriesApi.listStaleRenders({ summaryOnly: true });
    staleCount.value = res.items.length;
  } catch {
    // Non-critical background check on mount
  }
}

async function fetchAllStaleItems(): Promise<StaleRenderItemDTO[]> {
  const all: StaleRenderItemDTO[] = [];
  const seen = new Set<string>();
  let offset = 0;

  while (true) {
    const res = await entriesApi.listStaleRenders({ limit: PAGE_LIMIT, offset });
    for (const item of res.items) {
      const key = `${item.entryId}:${item.locale}`;
      if (!seen.has(key)) {
        seen.add(key);
        all.push(item);
      }
    }
    if (res.items.length < PAGE_LIMIT) break;
    offset += res.items.length;
  }

  return all;
}

async function startRerender(): Promise<void> {
  if (running.value) return;
  running.value = true;
  done.value = 0;
  total.value = 0;

  try {
    const items = await fetchAllStaleItems();
    if (items.length === 0) {
      staleCount.value = 0;
      return;
    }

    total.value = items.length;
    let cursor = 0;
    let succeeded = 0;
    let failed = 0;

    const workerCount = Math.min(CONCURRENCY, items.length);
    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (cursor < items.length) {
          const item = items[cursor]!;
          cursor += 1;
          try {
            const compiled = await renderMarkdownBrowser(item.contentMd, {
              allowStyleBlocks: true,
            });
            await entriesApi.patchTranslationRender(item.entryId, item.locale, {
              renderedHtml: compiled.renderedHtml,
              toc: compiled.toc,
              features: compiled.features,
              renderVersion: compiled.renderVersion,
              renderMode: compiled.renderMode,
            });
            succeeded += 1;
          } catch {
            failed += 1;
          } finally {
            done.value += 1;
          }
        }
      }),
    );

    if (failed === 0) {
      staleCount.value = 0;
      toast.success(t("adminEntries.staleRendersDone", { count: succeeded }));
    } else {
      toast.error(
        t("adminEntries.staleRendersDoneWithErrors", {
          completed: succeeded,
          failed,
        }),
      );
      await refreshSummary();
    }
  } catch (err) {
    toastApiError(err, t("adminEntries.staleRendersFailed"));
  } finally {
    running.value = false;
  }
}

onMounted(() => {
  void refreshSummary();
});
</script>

<template>
  <RinCallout v-if="staleCount > 0 || running" :tone="running ? 'info' : 'warning'" compact>
    <RinProgress
      v-if="running"
      spinning
      :indeterminate="total === 0"
      :value="percent"
      :label="
        total > 0
          ? t('adminEntries.staleRendersProgress', { done, total })
          : t('adminEntries.staleRendersPreparing')
      "
      :hint="t('adminEntries.staleRendersHint')"
    />
    <RinRow v-else :gap="3" align="center" justify="between" wrap>
      <RinRow :gap="2" align="start" class="rin-stale-renders-lead">
        <span class="rin-callout-icon rin-stale-renders-icon" aria-hidden="true">
          <Sparkles :size="15" />
        </span>
        <RinColumn :gap="1" class="rin-stale-renders-copy">
          <strong class="rin-stale-renders-title">
            {{ t("adminEntries.staleRendersTitle", { count: staleCount }) }}
          </strong>
          <p class="rin-stale-renders-desc">
            {{ t("adminEntries.staleRendersDesc") }}
          </p>
        </RinColumn>
      </RinRow>
      <RinButton type="button" variant="secondary" size="sm" @click="void startRerender()">
        <RefreshCw :size="14" />
        <span>{{ t("adminEntries.staleRendersAction") }}</span>
      </RinButton>
    </RinRow>
  </RinCallout>
</template>

<style scoped lang="less">
.rin-stale-renders-lead {
  flex: 1 1 16rem;
  min-width: 0;
}

.rin-stale-renders-icon {
  margin-top: 0.125rem;
}

.rin-stale-renders-copy {
  min-width: 0;
}

.rin-stale-renders-title {
  font-size: 0.875rem;
  font-weight: 600;
  line-height: 1.35;
  color: var(--rin-text);
}

.rin-stale-renders-desc {
  margin: 0;
  font-size: 0.8125rem;
  line-height: 1.5;
  color: var(--rin-text-muted);
}
</style>
