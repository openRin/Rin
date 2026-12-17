<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-sdk";
import { RinButton } from "@openrin/ui";
import { RefreshCw } from "lucide-vue-next";
import { openRenderUpgradePrompt, renderVersionState } from "./render-version.ts";

const { t } = useAdminI18n();
</script>

<template>
  <RinButton
    v-if="renderVersionState.outdatedCount > 0 && !renderVersionState.promptOpen"
    variant="secondary"
    size="sm"
    :title="t('adminEntries.rerenderStale')"
    @click="openRenderUpgradePrompt"
  >
    <RefreshCw :size="14" />
    <span>{{ t("adminEntries.renderUpgradeChip", { count: renderVersionState.outdatedCount }) }}</span>
  </RinButton>
</template>
