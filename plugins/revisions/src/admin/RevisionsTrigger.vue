<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import { RinButton } from "@openrin/ui";
import { History } from "lucide-vue-next";
import { defineAsyncComponent, ref } from "vue";

const RevisionsDialog = defineAsyncComponent(() => import("./RevisionsDialog.vue"));

const props = defineProps<{
  entryId?: number | null;
  locale?: string;
  reloadEntry?: () => Promise<void> | void;
  currentTitle?: string;
  currentSummary?: string;
  currentContentMd?: string;
}>();

const { t } = useAdminI18n();
const dialogOpen = ref(false);
</script>

<template>
  <template v-if="props.entryId">
    <RinButton variant="secondary" size="sm" @click="dialogOpen = true">
      <History :size="14" />
      <span>{{ t("revisions.buttonLabel") }}</span>
    </RinButton>

    <RevisionsDialog
      v-if="dialogOpen"
      v-model:open="dialogOpen"
      :entry-id="props.entryId"
      :locale="props.locale || 'zh-CN'"
      :current-title="props.currentTitle ?? ''"
      :current-summary="props.currentSummary ?? ''"
      :current-content-md="props.currentContentMd ?? ''"
      :reload-entry="props.reloadEntry"
    />
  </template>
</template>
