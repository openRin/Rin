<script setup lang="ts">
import { computed } from "vue";
import { computeTextDiff } from "../lib/text-diff.ts";

const props = defineProps<{
  originalText?: string;
  proposedText: string;
  originalLabel: string;
  proposedLabel: string;
}>();

const diff = computed(() => computeTextDiff(props.originalText ?? "", props.proposedText));
</script>

<template>
  <div class="admin-translate-diff-box">
    <div v-if="props.originalText" class="admin-diff-line" data-kind="removed">
      <span class="admin-diff-gutter" aria-hidden="true">−</span>
      <div class="admin-diff-content">
        <span class="admin-diff-tag">{{ props.originalLabel }}: </span>
        <template v-for="(seg, idx) in diff.oldSegments" :key="idx">
          <del v-if="seg.type === 'removed'" class="admin-diff-del">{{ seg.text }}</del>
          <template v-else>{{ seg.text }}</template>
        </template>
      </div>
    </div>

    <div v-if="props.proposedText" class="admin-diff-line" data-kind="added">
      <span class="admin-diff-gutter" aria-hidden="true">+</span>
      <div class="admin-diff-content">
        <span class="admin-diff-tag">{{ props.proposedLabel }}: </span>
        <template v-for="(seg, idx) in diff.newSegments" :key="idx">
          <ins v-if="seg.type === 'added'" class="admin-diff-add">{{ seg.text }}</ins>
          <template v-else>{{ seg.text }}</template>
        </template>
      </div>
    </div>
  </div>
</template>
