<script setup lang="ts">
import type { MirrorStatusDTO } from "@openrin/contracts";
import { RinBadge, RinButton, RinCard, RinColumn, RinRow, RinSpinner } from "@openrin/ui";
import { Layers } from "lucide-vue-next";
import { computed } from "vue";
import { useAdminI18n } from "../../lib/i18n.ts";

const props = defineProps<{
  status: MirrorStatusDTO | null;
  syncing: boolean;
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
  <RinCard v-if="status?.bound && (!status.initialized || syncing)" class="admin-mirror-banner">
    <RinColumn :gap="3">
      <RinRow align="center" justify="between" :gap="3" wrap>
        <RinRow align="center" :gap="2" wrap>
          <Layers :size="16" aria-hidden="true" />
          <span class="rin-text" data-size="sm" data-weight="semibold">
            {{ t("adminSettings.mirrorBannerTitle") }}
          </span>
          <RinBadge tone="warning">
            {{ t("adminSettings.mirrorBannerBadge") }}
          </RinBadge>
          <code v-if="status.bindingName" class="admin-migration-code">
            {{ status.bindingName }}
          </code>
        </RinRow>
        <RinButton type="button" size="sm" :disabled="syncing" @click="emit('sync')">
          {{ syncing ? t("adminSettings.mirrorSyncing") : t("adminSettings.mirrorSyncNow") }}
        </RinButton>
      </RinRow>
      <p class="rin-text" data-size="xs" data-tone="muted" style="line-height: 1.6;">
        {{ t("adminSettings.mirrorBannerDesc", { name: status.bindingName ?? "SITE_BUCKET" }) }}
      </p>
      <RinColumn v-if="syncing" :gap="2" class="admin-mirror-progress">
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
