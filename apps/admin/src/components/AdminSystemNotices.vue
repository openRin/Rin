<script setup lang="ts">
import {
  RinBadge,
  RinButton,
  RinCallout,
  RinCode,
  RinColumn,
  RinProgress,
  RinRow,
} from "@openrin/ui";
import { Database, Layers, RefreshCw } from "lucide-vue-next";
import { computed } from "vue";
import { useRoute } from "vue-router";
import { useAdminI18n } from "../lib/i18n.ts";
import {
  dismissRenderUpgradePrompt,
  RENDER_VERSION,
  renderVersionState,
  runBatchRerender,
} from "../lib/render-version.ts";
import { sessionState } from "../lib/session.ts";
import { applyPendingMigrations, migrationState } from "../lib/system-notices.ts";
import { useMirrorSync } from "../lib/use-mirror-sync.ts";

const route = useRoute();
const { t } = useAdminI18n();
const { mirrorStatus, syncingMirror, mirrorJob, mirrorProgressPercent, triggerMirrorSync } =
  useMirrorSync();

const isAdmin = computed(() => sessionState.user?.role === "admin");

const showMigrations = computed(() => isAdmin.value && migrationState.pending.length > 0);
const showMirrorNotice = computed(() => {
  if (!isAdmin.value || !mirrorStatus.value?.bound) return false;
  if (!mirrorStatus.value.initialized) return true;
  return syncingMirror.value && route.path !== "/settings";
});
const showRenderNotice = computed(
  () =>
    (renderVersionState.promptOpen && renderVersionState.outdatedCount > 0) ||
    renderVersionState.rerendering,
);

const hasAnyNotice = computed(
  () => showMigrations.value || showMirrorNotice.value || showRenderNotice.value,
);

const mirrorTotal = computed(() => mirrorJob.value?.total ?? 0);
const mirrorCompleted = computed(() => mirrorJob.value?.completed ?? 0);

const renderProgressPercent = computed(() => {
  if (!renderVersionState.progressTotal) return 0;
  return Math.min(
    100,
    Math.round((renderVersionState.progressDone / renderVersionState.progressTotal) * 100),
  );
});
</script>

<template>
  <RinColumn v-if="hasAnyNotice" :gap="3" class="admin-system-notices">
    <RinCallout
      v-if="showMigrations"
      tone="warning"
      :title="t('adminSettings.migrationsTitle')"
      :description="t('adminSettings.migrationsDesc')"
    >
      <template #icon>
        <Database :size="16" />
      </template>
      <template #badges>
        <RinBadge tone="warning">
          {{ t("adminSettings.migrationsPending", { count: migrationState.pending.length }) }}
        </RinBadge>
      </template>
      <template #actions>
        <RinButton
          type="button"
          size="sm"
          :disabled="migrationState.applying"
          @click="applyPendingMigrations(t)"
        >
          {{
            migrationState.applying
              ? t("adminSettings.migrationsApplying")
              : t("adminSettings.migrationsApply")
          }}
        </RinButton>
      </template>
      <RinRow :gap="2" wrap>
        <RinCode v-for="name in migrationState.pending" :key="name" :code="name" variant="chip" />
      </RinRow>
    </RinCallout>

    <RinCallout
      v-if="showMirrorNotice"
      tone="warning"
      :title="t('adminSettings.mirrorBannerTitle')"
      :description="
        t('adminSettings.mirrorBannerDesc', {
          name: mirrorStatus?.bindingName ?? 'SITE_BUCKET',
        })
      "
    >
      <template #icon>
        <Layers :size="16" />
      </template>
      <template #badges>
        <RinBadge tone="warning">
          {{ t("adminSettings.mirrorBannerBadge") }}
        </RinBadge>
        <RinCode
          v-if="mirrorStatus?.bindingName"
          :code="mirrorStatus.bindingName"
          variant="chip"
        />
      </template>
      <template #actions>
        <RinButton type="button" size="sm" :disabled="syncingMirror" @click="triggerMirrorSync">
          {{ syncingMirror ? t("adminSettings.mirrorSyncing") : t("adminSettings.mirrorSyncNow") }}
        </RinButton>
      </template>
      <RinProgress
        v-if="syncingMirror"
        spinning
        :indeterminate="mirrorTotal === 0"
        :value="mirrorProgressPercent"
        :label="
          mirrorTotal > 0
            ? t('adminSettings.mirrorProgressRunning', {
                completed: mirrorCompleted,
                total: mirrorTotal,
                percent: mirrorProgressPercent,
              })
            : t('adminSettings.mirrorProgressPreparing')
        "
        :hint="t('adminSettings.mirrorBackgroundHint')"
      />
    </RinCallout>

    <RinCallout
      v-if="showRenderNotice"
      tone="info"
      :title="t('adminEntries.renderUpgradeTitle', { version: RENDER_VERSION })"
      :description="
        t('adminEntries.renderUpgradeDesc', {
          count: renderVersionState.outdatedCount,
          minVersion: renderVersionState.minCachedVersion ?? 1,
        })
      "
    >
      <template #icon>
        <RefreshCw :size="16" />
      </template>
      <template #badges>
        <RinBadge tone="warning">v{{ renderVersionState.minCachedVersion ?? 1 }}</RinBadge>
        <span class="rin-text" data-size="xs" data-tone="muted">→</span>
        <RinBadge tone="accent">v{{ RENDER_VERSION }}</RinBadge>
      </template>
      <template #actions>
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
  </RinColumn>
</template>
