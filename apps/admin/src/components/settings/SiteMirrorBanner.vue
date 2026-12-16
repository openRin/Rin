<script setup lang="ts">
import type { MirrorStatusDTO } from "@openrin/contracts";
import { RinBadge, RinButton, RinCard, RinColumn, RinRow } from "@openrin/ui";
import { Layers } from "lucide-vue-next";
import { useAdminI18n } from "../../lib/i18n.ts";

defineProps<{
  status: MirrorStatusDTO | null;
  syncing: boolean;
}>();

const emit = defineEmits<{
  sync: [];
}>();

const { t } = useAdminI18n();
</script>

<template>
  <RinCard v-if="status?.bound && !status.initialized" class="admin-mirror-banner">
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
    </RinColumn>
  </RinCard>
</template>
