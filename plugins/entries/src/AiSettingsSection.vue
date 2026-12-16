<script setup lang="ts">
import { AdminSectionCard, type SettingsFormState, useAdminI18n } from "@openrin/admin-sdk";
import { DEFAULT_WORKERS_AI_MODEL } from "@openrin/contracts";
import { RinBadge, RinCheckbox, RinColumn, RinGrid, RinInput } from "@openrin/ui";
import { ref, watch } from "vue";

const props = defineProps<{
  form: SettingsFormState;
}>();

const { t } = useAdminI18n();

const useExternalAi = ref(Boolean(props.form.hasAiKey || props.form.aiApiKey.trim()));
watch(
  () => props.form.hasAiKey,
  (hasKey) => {
    if (hasKey) {
      useExternalAi.value = true;
    }
  },
);
</script>

<template>
  <AdminSectionCard
    :title="t('adminSettings.aiSection')"
    :description="props.form.workersAiBound ? t('adminSettings.workersAiBoundHint') : t('adminSettings.workersAiHint')"
  >
    <template #badges>
      <RinBadge :tone="props.form.workersAiBound ? 'success' : 'muted'">
        {{
          props.form.workersAiBound
            ? t("adminSettings.workersAiBound", { name: props.form.workersAiBindingName ?? "AI" })
            : t("adminSettings.workersAiNotBound")
        }}
      </RinBadge>
      <RinBadge v-if="props.form.hasAiKey" tone="success">
        {{ t("adminSettings.secretSet") }}
      </RinBadge>
    </template>
    <template v-if="props.form.workersAiBound">
      <RinColumn :gap="1">
        <RinInput
          id="workers-ai-model"
          v-model="props.form.workersAiModel"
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
    <RinGrid v-if="!props.form.workersAiBound || useExternalAi" :cols="3" :gap="3">
      <RinInput id="ai-url" v-model="props.form.aiApiUrl" :label="t('adminSettings.aiApiUrl')" />
      <RinInput id="ai-model" v-model="props.form.aiModel" :label="t('adminSettings.aiModel')" />
      <RinInput
        id="ai-key"
        v-model="props.form.aiApiKey"
        type="password"
        :label="t('adminSettings.aiApiKey')"
      />
    </RinGrid>
  </AdminSectionCard>
</template>
