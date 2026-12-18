<script setup lang="ts">
import { isModuleEnabled, sessionState, useAdminI18n } from "@openrin/admin-runtime";
import { RinBadge, RinButton, RinCode, RinColumn, RinProgress, RinRow } from "@openrin/ui";
import { Layers } from "lucide-vue-next";
import { computed } from "vue";
import { useRoute } from "vue-router";
import { useMirrorSync } from "./use-mirror-sync.ts";

const route = useRoute();
const { t } = useAdminI18n();
const { mirrorStatus, syncingMirror, mirrorJob, mirrorProgressPercent, triggerMirrorSync } =
  useMirrorSync();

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
const showMirrorNotice = computed(() => {
  if (!isAdmin.value || isAuthRoute.value || !mirrorStatus.value?.bound) return false;
  if (isMirrorUninitialized.value || isMirrorNeedsRebuild.value) return true;
  return syncingMirror.value && route.path !== "/settings";
});
const isWarningTone = computed(
  () => !syncingMirror.value && (isMirrorUninitialized.value || isMirrorNeedsRebuild.value),
);
const mirrorBadgeTone = computed(() => (isWarningTone.value ? "warning" : "accent"));
const mirrorNoticeTitle = computed(() =>
  isMirrorUninitialized.value
    ? t("adminSettings.mirrorBannerTitle")
    : t("adminSettings.mirrorStaleTitle"),
);
const mirrorNoticeDesc = computed(() =>
  isMirrorUninitialized.value
    ? t("adminSettings.mirrorBannerDesc", {
        name: mirrorStatus.value?.bindingName ?? "SITE_BUCKET",
      })
    : t("adminSettings.mirrorStaleDesc"),
);
const mirrorNoticeBadge = computed(() => {
  if (syncingMirror.value) return t("adminSettings.mirrorSyncing");
  if (isMirrorUninitialized.value) return t("adminSettings.mirrorBannerBadge");
  return t("adminSettings.mirrorStaleBadge");
});
const mirrorActionLabel = computed(() => {
  if (syncingMirror.value) return t("adminSettings.mirrorSyncing");
  return isMirrorUninitialized.value
    ? t("adminSettings.mirrorSyncNow")
    : t("adminSettings.mirrorRebuildNow");
});
const mirrorTotal = computed(() => mirrorJob.value?.total ?? 0);
const mirrorCompleted = computed(() => mirrorJob.value?.completed ?? 0);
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
        <RinRow :gap="2" align="start" class="rin-mirror-float__header">
          <span class="rin-mirror-float__icon" aria-hidden="true">
            <Layers :size="15" />
          </span>
          <RinColumn :gap="1" class="rin-mirror-float__title-group">
            <strong class="rin-mirror-float__title">{{ mirrorNoticeTitle }}</strong>
            <RinRow :gap="1" align="center" wrap>
              <RinBadge :tone="mirrorBadgeTone">
                {{ mirrorNoticeBadge }}
              </RinBadge>
              <RinCode
                v-if="mirrorStatus?.bindingName"
                :code="mirrorStatus.bindingName"
                variant="chip"
              />
            </RinRow>
          </RinColumn>
        </RinRow>

        <p class="rin-mirror-float__desc">{{ mirrorNoticeDesc }}</p>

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
@import (reference) "@openrin/ui/styles/tokens.less";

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
    border-color: color-mix(in srgb, var(--rin-warning) 44%, var(--rin-border));
    background: color-mix(in srgb, var(--rin-warning) 6%, var(--rin-surface));

    .rin-mirror-float__icon {
      color: var(--rin-warning);
      background: color-mix(in srgb, var(--rin-warning) 14%, transparent);
    }
  }

  &.is-info {
    border-color: color-mix(in srgb, var(--rin-accent) 26%, var(--rin-border));

    .rin-mirror-float__icon {
      color: var(--rin-accent);
      background: var(--rin-surface-muted);
    }
  }
}

.rin-mirror-float__header {
  min-width: 0;
}

.rin-mirror-float__icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 1.75rem;
  height: 1.75rem;
  border-radius: var(--rin-radius-md);
  margin-top: 0.0625rem;
}

.rin-mirror-float__title-group {
  flex: 1;
  min-width: 0;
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
