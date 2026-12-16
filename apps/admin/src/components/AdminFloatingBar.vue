<script setup lang="ts">
import { RinRow } from "@openrin/ui";

const props = withDefaults(
  defineProps<{
    open: boolean;
    label: string;
    wide?: boolean;
  }>(),
  {
    wide: false,
  },
);
</script>

<template>
  <Transition name="admin-save-bar">
    <div
      v-if="props.open"
      class="admin-save-bar"
      :class="{ 'admin-batch-bar': props.wide }"
      role="region"
      :aria-label="props.label"
    >
      <RinRow align="center" justify="between" :gap="3" wrap>
        <RinRow align="center" :gap="2">
          <span class="admin-save-bar-dot" aria-hidden="true" />
          <span class="rin-text" data-size="xs" data-weight="medium">
            {{ props.label }}
          </span>
          <slot name="leading" />
        </RinRow>
        <RinRow v-if="$slots.actions" align="center" :gap="2" wrap>
          <slot name="actions" />
        </RinRow>
      </RinRow>
    </div>
  </Transition>
</template>
