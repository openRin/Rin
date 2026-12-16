<script setup lang="ts">
import { RinBadge, RinButton, RinColumn, RinDialog, RinRow } from "@openrin/ui";
import { RefreshCw } from "lucide-vue-next";
import { computed } from "vue";
import { useAdminI18n } from "../lib/i18n.ts";
import {
  dismissRenderUpgradePrompt,
  RENDER_VERSION,
  renderVersionState,
  runBatchRerender,
} from "../lib/render-version.ts";

const { t } = useAdminI18n();

const progressPercent = computed(() => {
  if (!renderVersionState.progressTotal) return 0;
  return Math.min(
    100,
    Math.round((renderVersionState.progressDone / renderVersionState.progressTotal) * 100),
  );
});

function handleUpdateOpen(open: boolean) {
  if (!open && !renderVersionState.rerendering) {
    dismissRenderUpgradePrompt();
  }
}
</script>

<template>
  <RinDialog
    :open="renderVersionState.promptOpen"
    :title="t('adminEntries.renderUpgradeTitle', { version: RENDER_VERSION })"
    size="sm"
    @update:open="handleUpdateOpen"
  >
    <RinColumn :gap="4">
      <RinRow :gap="2" align="center" wrap>
        <RinBadge tone="warning">v{{ renderVersionState.minCachedVersion ?? 1 }}</RinBadge>
        <span class="rin-text" data-size="xs" data-tone="muted">→</span>
        <RinBadge tone="accent">v{{ RENDER_VERSION }}</RinBadge>
      </RinRow>

      <p class="rin-text" data-size="sm" data-tone="muted">
        {{
          t("adminEntries.renderUpgradeDesc", {
            count: renderVersionState.outdatedCount,
            minVersion: renderVersionState.minCachedVersion ?? 1,
          })
        }}
      </p>

      <RinColumn v-if="renderVersionState.rerendering" :gap="2">
        <div class="admin-render-progress-track">
          <div
            class="admin-render-progress-bar"
            :style="{ width: `${progressPercent}%` }"
          />
        </div>
        <span class="rin-text" data-size="xs" data-tone="muted">
          {{
            t("adminEntries.rerenderProgress", {
              done: renderVersionState.progressDone,
              total: renderVersionState.progressTotal,
            })
          }}
        </span>
      </RinColumn>

      <RinRow :gap="2" justify="end" wrap>
        <RinButton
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
      </RinRow>
    </RinColumn>
  </RinDialog>
</template>
