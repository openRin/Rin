<script setup lang="ts">
import { computed, useId } from "vue";

export interface RinTextareaProps {
  modelValue: string;
  label?: string;
  placeholder?: string;
  rows?: number;
  required?: boolean;
  disabled?: boolean;
  error?: string;
  id?: string;
}

const props = withDefaults(defineProps<RinTextareaProps>(), {
  rows: 3,
  required: false,
  disabled: false,
});

const emit = defineEmits<{
  "update:modelValue": [value: string];
}>();

const autoId = useId();
const textareaId = computed(() => props.id ?? autoId);

function handleInput(event: Event) {
  emit("update:modelValue", (event.target as HTMLTextAreaElement).value);
}
</script>

<template>
  <div class="rin-field">
    <label v-if="props.label" :for="textareaId" class="rin-field-label">
      {{ props.label }}
    </label>
    <textarea
      :id="textareaId"
      :value="props.modelValue"
      :placeholder="props.placeholder"
      :rows="props.rows"
      :required="props.required"
      :disabled="props.disabled"
      class="rin-textarea"
      @input="handleInput"
    />
    <p v-if="props.error" class="rin-field-error">
      {{ props.error }}
    </p>
  </div>
</template>
