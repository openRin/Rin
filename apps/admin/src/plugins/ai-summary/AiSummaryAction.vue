<script setup lang="ts">
import { RinButton } from "@openrin/ui";
import { Sparkles } from "lucide-vue-next";
import { useAdminI18n } from "../../lib/i18n.ts";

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
