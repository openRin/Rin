<script setup lang="ts">
export interface RinInputProps {
  modelValue: string;
  label?: string;
  type?: "text" | "password" | "email" | "url" | "search";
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
  <div class="flex flex-col gap-1.5 min-w-0">
    <label
      v-if="props.label"
      :for="props.id"
      class="text-xs font-medium text-[var(--rin-text)] leading-5 truncate"
    >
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
      @input="handleInput"
      class="h-9 w-full rounded-[var(--rin-radius-md)] border border-[var(--rin-border)] bg-[var(--rin-surface)] px-3 text-sm text-[var(--rin-text)] placeholder:text-[var(--rin-text-muted)] focus:border-[var(--rin-accent)] focus:outline-none disabled:opacity-50"
    />
    <p v-if="props.error" class="text-xs text-[var(--rin-danger)]">
      {{ props.error }}
    </p>
  </div>
</template>
