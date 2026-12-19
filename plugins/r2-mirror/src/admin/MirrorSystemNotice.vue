<script setup lang="ts">
import { isModuleEnabled, sessionState, useAdminI18n } from "@openrin/admin-runtime";
import { RinButton, RinColumn, RinProgress, RinRow } from "@openrin/ui";
import { computed } from "vue";
import { useRoute } from "vue-router";
import { useMirrorSync } from "./use-mirror-sync.ts";

const route = useRoute();
const { t } = useAdminI18n();
const {
  mirrorStatus,
  syncingMirror,
  mirrorJob,
  mirrorProgressPercent,
  rerenderPhase,
  rerenderProgressPercent,
  hasStaleEntries,
  triggerMirrorSync,
} = useMirrorSync();

const isAdmin = computed(() => sessionState.user?.role === "admin");
const isAuthRoute = computed(
  () =>
    route.path === "/login" ||
    route.path === "/setup" ||
    route.path.startsWith("/login/") ||
    route.path.startsWith("/setup/"),
);
const hasDemoMode = computed(() => isModuleEnabled("demo-mode"));
const isMirrorUninitialized = computed(() =>
  Boolean(mirrorStatus.value?.bound && !mirrorStatus.value.initialized),
);
const isMirrorNeedsRebuild = computed(() =>
  Boolean(
    mirrorStatus.value?.bound && mirrorStatus.value.initialized && mirrorStatus.value.needsRebuild,
  ),
);
const showUnifiedStaleCopy = computed(
  () => !isMirrorUninitialized.value && (hasStaleEntries.value || rerenderPhase.value.active),
);
const staleDisplayCount = computed(() =>
  rerenderPhase.value.active
    ? rerenderPhase.value.total
    : (mirrorStatus.value?.staleEntryCount ?? 0),
);
const showMirrorNotice = computed(() => {
  if (!isAdmin.value || isAuthRoute.value || !mirrorStatus.value?.bound) return false;
  if (isMirrorUninitialized.value || isMirrorNeedsRebuild.value || hasStaleEntries.value) {
    return true;
  }
  return syncingMirror.value && route.path !== "/settings";
});
const isWarningTone = computed(
  () =>
    !syncingMirror.value &&
    (isMirrorUninitialized.value || isMirrorNeedsRebuild.value || hasStaleEntries.value),
);
const mirrorNoticeTitle = computed(() => {
  if (isMirrorUninitialized.value) return t("adminSettings.mirrorBannerTitle");
  if (showUnifiedStaleCopy.value) return t("adminSettings.mirrorUnifiedTitle");
  return t("adminSettings.mirrorStaleTitle");
});
const mirrorNoticeDesc = computed(() => {
  if (isMirrorUninitialized.value) {
    return t("adminSettings.mirrorBannerDesc", {
      name: mirrorStatus.value?.bindingName ?? "SITE_BUCKET",
    });
  }
  if (showUnifiedStaleCopy.value) {
    return t("adminSettings.mirrorUnifiedDesc", { count: staleDisplayCount.value });
  }
  return t("adminSettings.mirrorStaleDesc");
});
const mirrorActionLabel = computed(() => {
  if (syncingMirror.value) return t("adminSettings.mirrorSyncing");
  if (isMirrorUninitialized.value) return t("adminSettings.mirrorSyncNow");
  if (showUnifiedStaleCopy.value) return t("adminSettings.mirrorUnifiedAction");
  return t("adminSettings.mirrorRebuildNow");
});
const mirrorTotal = computed(() => mirrorJob.value?.total ?? 0);
const mirrorCompleted = computed(() => mirrorJob.value?.completed ?? 0);
const progressLabel = computed(() => {
  if (rerenderPhase.value.active) {
    return rerenderPhase.value.total > 0
      ? t("adminSettings.mirrorRerenderProgress", {
          done: rerenderPhase.value.done,
          total: rerenderPhase.value.total,
        })
      : t("adminSettings.mirrorRerenderPreparing");
  }
  return mirrorTotal.value > 0
    ? t("adminSettings.mirrorProgressRunning", {
        completed: mirrorCompleted.value,
        total: mirrorTotal.value,
        percent: mirrorProgressPercent.value,
      })
    : t("adminSettings.mirrorProgressPreparing");
});
</script>

<template>
  <Transition name="rin-mirror-float">
    <aside
      v-if="showMirrorNotice"
      class="rin-mirror-float"
      :class="{
        'is-warning': isWarningTone,
        'is-info': !isWarningTone,
        'has-demo-pill': hasDemoMode,
      }"
      role="status"
      aria-live="polite"
    >
      <RinColumn :gap="2">
        <strong class="rin-mirror-float__title">{{ mirrorNoticeTitle }}</strong>

        <p class="rin-mirror-float__desc">{{ mirrorNoticeDesc }}</p>

        <RinProgress
          v-if="syncingMirror"
          spinning
          :indeterminate="rerenderPhase.active ? rerenderPhase.total === 0 : mirrorTotal === 0"
          :value="rerenderPhase.active ? rerenderProgressPercent : mirrorProgressPercent"
          :label="progressLabel"
          :hint="
            rerenderPhase.active
              ? t('adminSettings.mirrorRerenderHint')
              : t('adminSettings.mirrorBackgroundHint')
          "
        />

        <RinRow justify="end" align="center" :gap="2" class="rin-mirror-float__actions">
          <RinButton
            type="button"
            size="sm"
            variant="primary"
            :disabled="syncingMirror"
            :loading="syncingMirror"
            @click="triggerMirrorSync"
          >
            {{ mirrorActionLabel }}
          </RinButton>
        </RinRow>
      </RinColumn>
    </aside>
  </Transition>
</template>

<style scoped lang="less">
.rin-mirror-float {
  position: fixed;
  right: 1rem;
  bottom: 1rem;
  z-index: 45;
  width: min(23rem, calc(100vw - 2rem));
  padding: 0.875rem 1rem;
  border-radius: var(--rin-radius-lg);
  background: var(--rin-surface);
  color: var(--rin-text);
  border: 1px solid var(--rin-border);
  box-shadow: var(--rin-shadow-lg);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);

  &.has-demo-pill {
    bottom: 3.25rem;
  }

  &.is-warning {
    border-color: color-mix(in srgb, var(--rin-warning) 20%, var(--rin-border));
    background: color-mix(in srgb, var(--rin-warning) 2.5%, var(--rin-surface));
  }

  &.is-info {
    border-color: color-mix(in srgb, var(--rin-accent) 26%, var(--rin-border));
  }
}

.rin-mirror-float__title {
  font-size: 0.875rem;
  font-weight: 600;
  line-height: 1.35;
  color: var(--rin-text);
}

.rin-mirror-float__desc {
  margin: 0;
  font-size: 0.8125rem;
  line-height: 1.5;
  color: var(--rin-text-muted);
}

.rin-mirror-float__actions {
  padding-top: 0.125rem;
}

.rin-mirror-float-enter-active,
.rin-mirror-float-leave-active {
  transition:
    opacity var(--rin-motion-fast),
    transform var(--rin-motion-fast);
}

.rin-mirror-float-enter-from,
.rin-mirror-float-leave-to {
  opacity: 0;
  transform: translateY(0.5rem) scale(0.98);
}

@media (prefers-reduced-motion: reduce) {
  .rin-mirror-float-enter-active,
  .rin-mirror-float-leave-active {
    transition: none;
  }

  .rin-mirror-float-enter-from,
  .rin-mirror-float-leave-to {
    transform: none;
  }
}

@media (max-width: 639px) {
  .rin-mirror-float {
    left: 0.75rem;
    right: 0.75rem;
    bottom: 0.75rem;
    width: auto;

    &.has-demo-pill {
      bottom: 3.25rem;
    }
  }
}
</style>
