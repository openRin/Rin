<script setup lang="ts">
export interface RinInputProps {
  modelValue: string;
  label?: string;
  type?: "text" | "password" | "email" | "url" | "search" | "datetime-local";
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

function handleInput(event: Event) {
  const target = event.target as HTMLInputElement;
  emit("update:modelValue", target.value);
}
</script>

<template>
  <div class="rin-field">
    <label v-if="props.label" :for="props.id" class="rin-field-label">
      {{ props.label }}
    </label>
    <input
      :id="props.id"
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
