<script setup lang="ts">
import { computed, useId } from "vue";

export interface RinInputProps {
  modelValue: string;
  label?: string;
  type?: "text" | "password" | "email" | "url" | "search" | "number" | "datetime-local";
  placeholder?: string;
  required?: boolean;
  disabled?: boolean;
  error?: string;
  id?: string;
  autocomplete?: string;
}

const props = withDefaults(defineProps<RinInputProps>(), {
  type: "text",
  required: false,
  disabled: false,
});

const emit = defineEmits<{
  "update:modelValue": [value: string];
}>();

const autoId = useId();
const inputId = computed(() => props.id ?? autoId);

function handleInput(event: Event) {
  const target = event.target as HTMLInputElement;
  emit("update:modelValue", target.value);
}
</script>

<template>
  <div class="rin-field">
    <label v-if="props.label" :for="inputId" class="rin-field-label">
      {{ props.label }}
    </label>
    <input
      :id="inputId"
      :type="props.type"
      :value="props.modelValue"
      :placeholder="props.placeholder"
      :required="props.required"
      :disabled="props.disabled"
      :autocomplete="props.autocomplete"
      class="rin-input"
      @input="handleInput"
    />
    <p v-if="props.error" class="rin-field-error">
      {{ props.error }}
    </p>
  </div>
</template>
