<script setup lang="ts">
import { Check, Copy } from "lucide-vue-next";
import { onBeforeUnmount, ref } from "vue";
import { copyToClipboard } from "../clipboard.ts";
import RinButton from "./RinButton.vue";

export type RinCodeVariant = "chip" | "row" | "block";

const props = withDefaults(
  defineProps<{
    code: string;
    variant?: RinCodeVariant;
    copyable?: boolean;
    copyLabel?: string;
    copiedLabel?: string;
  }>(),
  {
    variant: "chip",
    copyable: false,
    copyLabel: "Copy",
    copiedLabel: "Copied",
  },
);

const emit = defineEmits<{
  copied: [];
}>();

const copied = ref(false);
let resetTimer: ReturnType<typeof setTimeout> | null = null;

onBeforeUnmount(() => {
  if (resetTimer !== null) {
    clearTimeout(resetTimer);
    resetTimer = null;
  }
});

async function handleCopy() {
  await copyToClipboard(props.code, {
    onSuccess: () => {
      copied.value = true;
      emit("copied");
      if (resetTimer !== null) clearTimeout(resetTimer);
      resetTimer = setTimeout(() => {
        copied.value = false;
      }, 1600);
    },
  });
}
</script>

<template>
  <code v-if="props.variant === 'chip'" class="rin-code-chip">{{ props.code }}</code>

  <div v-else-if="props.variant === 'row'" class="rin-code-row">
    <code class="rin-code-row-text">{{ props.code }}</code>
    <RinButton v-if="props.copyable" type="button" variant="secondary" size="sm" @click="handleCopy">
      <Check v-if="copied" :size="14" />
      <Copy v-else :size="14" />
      <span>{{ copied ? props.copiedLabel : props.copyLabel }}</span>
    </RinButton>
  </div>

  <div v-else class="rin-code-pre-wrap">
    <pre class="rin-code-pre" :data-copyable="props.copyable ? 'true' : undefined"><code>{{ props.code }}</code></pre>
    <RinButton
      v-if="props.copyable"
      type="button"
      variant="secondary"
      size="sm"
      class="rin-code-pre-copy"
      @click="handleCopy"
    >
      <Check v-if="copied" :size="14" />
      <Copy v-else :size="14" />
      <span>{{ copied ? props.copiedLabel : props.copyLabel }}</span>
    </RinButton>
  </div>
</template>
