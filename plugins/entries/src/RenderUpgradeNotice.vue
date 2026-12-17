<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-sdk";
import { RinBadge, RinButton, RinCallout, RinProgress } from "@openrin/ui";
import { RefreshCw } from "lucide-vue-next";
import { computed, onBeforeUnmount, onMounted } from "vue";
import {
  checkStaleRenders,
  dismissRenderUpgradePrompt,
  RENDER_VERSION,
  renderVersionState,
  runBatchRerender,
} from "./render-version.ts";

const { t } = useAdminI18n();

const showRenderNotice = computed(
  () =>
    (renderVersionState.promptOpen && renderVersionState.outdatedCount > 0) ||
    renderVersionState.rerendering,
);

const hasVersionUpgrade = computed(
  () =>
    renderVersionState.outdatedCount > 0 &&
    renderVersionState.minCachedVersion !== null &&
    renderVersionState.minCachedVersion < RENDER_VERSION,
);

const renderProgressPercent = computed(() => {
  if (!renderVersionState.progressTotal) return 0;
  return Math.min(
    100,
    Math.round((renderVersionState.progressDone / renderVersionState.progressTotal) * 100),
  );
});

function handleRefreshEvent(event: Event) {
  const force = Boolean((event as CustomEvent<{ force?: boolean }>).detail?.force);
  void checkStaleRenders({ force, autoPrompt: true });
}

onMounted(() => {
  void checkStaleRenders({ autoPrompt: true });
  window.addEventListener("rin:refresh-notices", handleRefreshEvent);
});

onBeforeUnmount(() => {
  window.removeEventListener("rin:refresh-notices", handleRefreshEvent);
});
</script>

<template>
  <RinCallout
    v-if="showRenderNotice"
    tone="info"
    :title="
      hasVersionUpgrade
        ? t('adminEntries.renderUpgradeTitle', { version: RENDER_VERSION })
        : t('adminEntries.rerenderRunningTitle')
    "
    :description="
      hasVersionUpgrade
        ? t('adminEntries.renderUpgradeDesc', {
            count: renderVersionState.outdatedCount,
            minVersion: renderVersionState.minCachedVersion ?? RENDER_VERSION,
          })
        : t('adminEntries.rerenderRunningDesc')
    "
  >
    <template #icon>
      <RefreshCw :size="16" />
    </template>
    <template #badges>
      <template v-if="hasVersionUpgrade">
        <RinBadge tone="warning">v{{ renderVersionState.minCachedVersion }}</RinBadge>
        <span class="rin-text" data-size="xs" data-tone="muted">→</span>
      </template>
      <RinBadge tone="accent">v{{ RENDER_VERSION }}</RinBadge>
    </template>
    <template #actions>
      <RinButton
        v-if="hasVersionUpgrade"
        variant="secondary"
        size="sm"
        :disabled="renderVersionState.rerendering"
        @click="dismissRenderUpgradePrompt"
      >
        {{ t("adminEntries.renderUpgradeLater") }}
      </RinButton>
      <RinButton
        variant="primary"
        size="sm"
        :disabled="renderVersionState.rerendering"
        @click="runBatchRerender(t)"
      >
        <RefreshCw :size="14" />
        <span>
          {{
            renderVersionState.rerendering
              ? t("adminEntries.rerendering")
              : t("adminEntries.renderUpgradeNow")
          }}
        </span>
      </RinButton>
    </template>
    <RinProgress
      v-if="renderVersionState.rerendering"
      :value="renderProgressPercent"
      :label="
        t('adminEntries.rerenderProgress', {
          done: renderVersionState.progressDone,
          total: renderVersionState.progressTotal,
        })
      "
    />
  </RinCallout>
</template>
