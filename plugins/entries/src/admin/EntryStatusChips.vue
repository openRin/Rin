<script setup lang="ts">
import type { EntryStatus } from "@openrin/blog-core/contracts";
import {
  Archive,
  CheckCircle2,
  Code2,
  Eye,
  EyeOff,
  FilePenLine,
  Link2,
  Lock,
} from "lucide-vue-next";
import { computed } from "vue";

const props = defineProps<{
  status: EntryStatus;
  listed: boolean;
  statusLabel: string;
  visibilityLabel: string;
  isProtected: boolean;
  protectedLabel: string;
  isRawHtml?: boolean;
  rawHtmlLabel?: string;
}>();

const statusMeta = computed(() => {
  switch (props.status) {
    case "published":
      return { icon: CheckCircle2, tone: "success" as const };
    case "archived":
      return { icon: Archive, tone: "muted" as const };
    default:
      return { icon: FilePenLine, tone: "warning" as const };
  }
});

const visibilityMeta = computed(() => {
  if (props.status !== "published") {
    return { icon: EyeOff, tone: "muted" as const };
  }
  return props.listed
    ? { icon: Eye, tone: "neutral" as const }
    : { icon: Link2, tone: "warning" as const };
});
</script>

<template>
  <span class="entry-status-chip" :data-tone="statusMeta.tone">
    <component :is="statusMeta.icon" :size="13" class="entry-status-chip-icon" />
    <span>{{ props.statusLabel }}</span>
  </span>
  <span
    v-if="props.status === 'published' && !props.listed"
    class="entry-status-chip"
    :data-tone="visibilityMeta.tone"
  >
    <component :is="visibilityMeta.icon" :size="13" class="entry-status-chip-icon" />
    <span>{{ props.visibilityLabel }}</span>
  </span>
  <span v-if="props.isProtected" class="entry-status-chip" data-tone="warning">
    <Lock :size="13" class="entry-status-chip-icon" />
    <span>{{ props.protectedLabel }}</span>
  </span>
  <span v-if="props.isRawHtml && props.rawHtmlLabel" class="entry-status-chip" data-tone="warning">
    <Code2 :size="13" class="entry-status-chip-icon" />
    <span>{{ props.rawHtmlLabel }}</span>
  </span>
</template>

<style scoped lang="less">
.entry-status-chip {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  height: var(--rin-control-h-sm);
  padding-inline: 0.625rem;
  border-radius: var(--rin-radius-md);
  border: 0;
  font-size: 0.75rem;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  flex-shrink: 0;

  &[data-tone="success"] {
    background: color-mix(in srgb, var(--rin-success) 11%, transparent);
    color: color-mix(in srgb, var(--rin-success) 75%, var(--rin-text));

    .entry-status-chip-icon {
      color: var(--rin-success);
    }
  }

  &[data-tone="warning"] {
    background: color-mix(in srgb, var(--rin-warning) 12%, transparent);
    color: color-mix(in srgb, var(--rin-warning) 70%, var(--rin-text));

    .entry-status-chip-icon {
      color: var(--rin-warning);
    }
  }

  &[data-tone="neutral"],
  &[data-tone="muted"] {
    background: color-mix(in srgb, var(--rin-text) 6%, transparent);
    color: var(--rin-text-muted);

    .entry-status-chip-icon {
      color: var(--rin-text-muted);
    }
  }
}

.entry-status-chip-icon {
  flex-shrink: 0;
}
</style>
