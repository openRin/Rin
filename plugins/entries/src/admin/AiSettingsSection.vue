<script setup lang="ts">
import {
  ensureSettingsSection,
  type SettingsFormState,
  useAdminI18n,
} from "@openrin/admin-runtime";
import { AdminSectionCard } from "@openrin/admin-ui";
import { DEFAULT_WORKERS_AI_MODEL } from "@openrin/contracts";
import { RinBadge, RinCheckbox, RinColumn, RinGrid, RinInput } from "@openrin/ui";
import { computed, ref, watch } from "vue";

const props = defineProps<{
  form: SettingsFormState;
}>();

const { t } = useAdminI18n();

const ai = computed(() =>
  ensureSettingsSection(props.form, "ai", {
    apiUrl: "",
    model: "",
    workersAiModel: "",
    prompt: "",
    apiKey: "",
    hasApiKey: false,
    workersAiBound: false,
    workersAiBindingName: null as string | null,
  }),
);

const useExternalAi = ref(Boolean(ai.value.hasApiKey || ai.value.apiKey.trim()));
watch(
  () => ai.value.hasApiKey,
  (hasKey) => {
    if (hasKey) useExternalAi.value = true;
  },
);
</script>

<template>
  <AdminSectionCard
    :title="t('adminSettings.aiSection')"
    :description="ai.workersAiBound ? t('adminSettings.workersAiBoundHint') : t('adminSettings.workersAiHint')"
  >
    <template #badges>
      <RinBadge variant="dot" :tone="ai.workersAiBound ? 'success' : 'muted'">
        {{
          ai.workersAiBound
            ? t("adminSettings.workersAiBound", { name: ai.workersAiBindingName ?? "AI" })
            : t("adminSettings.workersAiNotBound")
        }}
      </RinBadge>
      <RinBadge v-if="ai.hasApiKey" variant="dot" tone="success">
        {{ t("adminSettings.secretSet") }}
      </RinBadge>
    </template>
    <template v-if="ai.workersAiBound">
      <RinColumn :gap="1">
        <RinInput
          id="workers-ai-model"
          v-model="ai.workersAiModel"
          :label="t('adminSettings.workersAiModel')"
          :placeholder="DEFAULT_WORKERS_AI_MODEL"
        />
        <p class="rin-text" data-size="xs" data-tone="muted" style="line-height: 1.5;">
          {{ t("adminSettings.workersAiModelHint") }}
        </p>
      </RinColumn>
      <RinCheckbox
        id="ai-use-external"
        v-model="useExternalAi"
        :label="t('adminSettings.aiUseExternalOverride')"
      />
    </template>
    <RinGrid v-if="!ai.workersAiBound || useExternalAi" :cols="3" :gap="3">
      <RinInput id="ai-url" v-model="ai.apiUrl" :label="t('adminSettings.aiApiUrl')" />
      <RinInput id="ai-model" v-model="ai.model" :label="t('adminSettings.aiModel')" />
      <RinInput
        id="ai-key"
        v-model="ai.apiKey"
        type="password"
        :label="t('adminSettings.aiApiKey')"
      />
    </RinGrid>
  </AdminSectionCard>
</template>
