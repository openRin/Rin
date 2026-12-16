<script setup lang="ts">
import { RinCard, RinColumn, RinRow } from "@openrin/ui";

const props = withDefaults(
  defineProps<{
    title: string;
    description?: string;
    gap?: 2 | 3 | 4 | 5;
  }>(),
  {
    description: undefined,
    gap: 4,
  },
);
</script>

<template>
  <RinCard variant="elevated" padding="md">
    <RinColumn :gap="props.gap">
      <RinRow align="center" justify="between" :gap="3" wrap>
        <RinRow align="center" :gap="2" wrap>
          <slot name="icon" />
          <h2 class="rin-text" data-size="sm" data-weight="semibold">
            {{ props.title }}
          </h2>
          <slot name="badges" />
        </RinRow>
        <RinRow v-if="$slots.actions" align="center" :gap="2" wrap>
          <slot name="actions" />
        </RinRow>
      </RinRow>

      <p
        v-if="props.description"
        class="rin-text admin-section-desc"
        data-size="xs"
        data-tone="muted"
      >
        {{ props.description }}
      </p>

      <slot />
    </RinColumn>
  </RinCard>
</template>
