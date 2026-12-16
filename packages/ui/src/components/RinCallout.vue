<script setup lang="ts">
import RinColumn from "./RinColumn.vue";
import RinRow from "./RinRow.vue";

export type RinCalloutTone = "info" | "warning" | "success" | "danger" | "neutral";

const props = withDefaults(
  defineProps<{
    tone?: RinCalloutTone;
    title?: string;
    description?: string;
    compact?: boolean;
  }>(),
  {
    tone: "info",
    title: undefined,
    description: undefined,
    compact: false,
  },
);
</script>

<template>
  <div
    class="rin-callout"
    :data-tone="props.tone"
    :data-compact="props.compact ? 'true' : undefined"
    :role="props.tone === 'danger' ? 'alert' : 'status'"
  >
    <RinColumn :gap="props.compact ? 2 : 3">
      <RinRow
        v-if="props.title || $slots.title || $slots.icon || $slots.badges || $slots.actions"
        align="center"
        justify="between"
        :gap="3"
        wrap
      >
        <RinRow align="center" :gap="2" wrap>
          <span v-if="$slots.icon" class="rin-callout-icon" aria-hidden="true">
            <slot name="icon" />
          </span>
          <slot name="title">
            <span v-if="props.title" class="rin-text" data-size="sm" data-weight="semibold">
              {{ props.title }}
            </span>
          </slot>
          <slot name="badges" />
        </RinRow>
        <RinRow v-if="$slots.actions" align="center" :gap="2" wrap>
          <slot name="actions" />
        </RinRow>
      </RinRow>

      <p
        v-if="props.description"
        class="rin-text rin-callout-desc"
        data-size="xs"
        data-tone="muted"
      >
        {{ props.description }}
      </p>

      <slot />

      <div v-if="$slots.footer">
        <slot name="footer" />
      </div>
    </RinColumn>
  </div>
</template>
