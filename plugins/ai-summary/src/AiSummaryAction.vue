<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import { RinButton } from "@openrin/ui";
import { Sparkles } from "lucide-vue-next";

const props = defineProps<{
  entryId?: string | null;
  aiGenerating?: boolean;
  onGenerateAiSummary?: () => void;
}>();

const { t } = useAdminI18n();
</script>

<template>
  <RinButton
    v-if="props.entryId"
    variant="secondary"
    size="sm"
    :disabled="Boolean(props.aiGenerating)"
    @click="props.onGenerateAiSummary?.()"
  >
    <Sparkles :size="14" />
    <span>{{ props.aiGenerating ? t("adminEditor.summarizing") : t("adminEditor.aiSummary") }}</span>
  </RinButton>
</template>
