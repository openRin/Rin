<script setup lang="ts">
import { RinButton, RinCheckbox, RinRow } from "@openrin/ui";
import { Check, ListChecks } from "lucide-vue-next";
import { useAdminI18n } from "../lib/i18n.ts";

const props = withDefaults(
  defineProps<{
    selecting: boolean;
    total: number;
    selectedCount: number;
    allSelected: boolean;
    someSelected: boolean;
    disabled?: boolean;
  }>(),
  {
    disabled: false,
  },
);

const emit = defineEmits<{
  enter: [];
  exit: [];
  toggleAll: [];
}>();

const { t } = useAdminI18n();
</script>

<template>
  <template v-if="props.total > 0 || props.selecting">
    <RinButton
      v-if="!props.selecting"
      type="button"
      variant="secondary"
      size="sm"
      :disabled="props.disabled"
      @click="emit('enter')"
    >
      <ListChecks :size="14" />
      <span>{{ t("adminBatch.manage") }}</span>
    </RinButton>

    <RinRow v-else :gap="2" align="center" wrap>
      <RinCheckbox
        :model-value="props.allSelected"
        :indeterminate="props.someSelected"
        :disabled="props.disabled"
        :label="
          props.selectedCount > 0
            ? t('adminBatch.selectedProgress', {
                selected: props.selectedCount,
                total: props.total,
              })
            : t('adminBatch.selectAll', { count: props.total })
        "
        @select="emit('toggleAll')"
      />
      <RinButton
        type="button"
        variant="ghost"
        size="sm"
        :disabled="props.disabled"
        @click="emit('exit')"
      >
        <Check :size="14" />
        <span>{{ t("adminBatch.done") }}</span>
      </RinButton>
    </RinRow>
  </template>
</template>
