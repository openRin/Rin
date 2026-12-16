<script setup lang="ts">
import { LOCALE_LABELS, type SupportedLocale } from "@openrin/contracts";
import { RinCheckbox, RinRow } from "@openrin/ui";

const props = withDefaults(
  defineProps<{
    modelValue: readonly SupportedLocale[];
    locales: readonly SupportedLocale[];
    disabledLocales?: readonly SupportedLocale[];
    minSelected?: number;
  }>(),
  {
    disabledLocales: () => [],
    minSelected: 0,
  },
);

const emit = defineEmits<{
  "update:modelValue": [value: SupportedLocale[]];
}>();

function isDisabled(locale: SupportedLocale): boolean {
  return props.disabledLocales.includes(locale);
}

function toggleLocale(locale: SupportedLocale, checked: boolean) {
  if (isDisabled(locale)) return;
  if (checked) {
    if (!props.modelValue.includes(locale)) {
      emit("update:modelValue", [...props.modelValue, locale]);
    }
  } else {
    if (props.modelValue.length <= props.minSelected) return;
    emit(
      "update:modelValue",
      props.modelValue.filter((item) => item !== locale),
    );
  }
}
</script>

<template>
  <RinRow :gap="4" wrap>
    <RinRow v-for="loc in props.locales" :key="loc" :gap="1" align="center">
      <RinCheckbox
        :model-value="props.modelValue.includes(loc)"
        :disabled="isDisabled(loc)"
        @update:model-value="(checked) => toggleLocale(loc, Boolean(checked))"
      >
        <span>{{ LOCALE_LABELS[loc] }}</span>
      </RinCheckbox>
      <slot name="badge" :locale="loc" />
    </RinRow>
  </RinRow>
</template>
