<script setup lang="ts">
import type { MirrorStatusDTO } from "@openrin/contracts";
import { RinBadge, RinButton, RinCard, RinColumn, RinRow, RinSpinner } from "@openrin/ui";
import { computed } from "vue";
import { useAdminI18n } from "../../lib/i18n.ts";

const props = defineProps<{
  status: MirrorStatusDTO | null;
  syncing?: boolean;
}>();

const emit = defineEmits<{
  sync: [];
}>();

const { t } = useAdminI18n();

const job = computed(() => props.status?.job ?? null);
const total = computed(() => job.value?.total ?? 0);
const completed = computed(() => job.value?.completed ?? 0);
const percent = computed(() =>
  total.value > 0 ? Math.min(100, Math.round((completed.value / total.value) * 100)) : 0,
);
</script>

<template>
  <RinCard v-if="props.status?.bound && props.status.initialized" variant="elevated" padding="md">
    <RinColumn :gap="3">
      <RinRow align="center" justify="between" :gap="3" wrap>
        <RinRow align="center" :gap="2" wrap>
          <h2 class="rin-text" data-size="sm" data-weight="semibold">
            {{ t("adminSettings.mirrorSection") }}
          </h2>
          <RinBadge tone="success">
            {{
              t("adminSettings.r2Bound", {
                name: props.status.bindingName ?? "SITE_BUCKET",
              })
            }}
          </RinBadge>
          <RinBadge tone="success">
            {{ t("adminSettings.mirrorSyncedPages", { count: props.status.pageCount }) }}
          </RinBadge>
        </RinRow>
        <RinButton
          type="button"
          size="sm"
          variant="secondary"
          :disabled="props.syncing"
          @click="emit('sync')"
        >
          {{ props.syncing ? t("adminSettings.mirrorSyncing") : t("adminSettings.mirrorRebuild") }}
        </RinButton>
      </RinRow>
      <p class="rin-text" data-size="xs" data-tone="muted" style="line-height: 1.6;">
        {{ t("adminSettings.mirrorSectionDesc") }}
      </p>
      <RinRow v-if="props.status.siteOrigin" :gap="2" align="center">
        <code class="admin-migration-code">{{ props.status.siteOrigin }}</code>
      </RinRow>
      <RinColumn v-if="props.syncing" :gap="2" class="admin-mirror-progress">
        <RinRow align="center" :gap="2">
          <RinSpinner size="sm" />
          <span class="rin-text" data-size="xs" data-weight="medium">
            {{
              total > 0
                ? t("adminSettings.mirrorProgressRunning", { completed, total, percent })
                : t("adminSettings.mirrorProgressPreparing")
            }}
          </span>
        </RinRow>
        <div class="admin-render-progress-track">
          <div
            class="admin-render-progress-bar"
            :data-indeterminate="total === 0 ? 'true' : undefined"
            :style="total > 0 ? { width: `${percent}%` } : undefined"
          />
        </div>
        <p class="rin-text" data-size="xs" data-tone="muted">
          {{ t("adminSettings.mirrorBackgroundHint") }}
        </p>
      </RinColumn>
    </RinColumn>
  </RinCard>
</template>
