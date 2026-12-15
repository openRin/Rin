<script setup lang="ts">
export interface RinAlertProps {
  tone?: "error" | "success" | "info";
}

const props = withDefaults(defineProps<RinAlertProps>(), {
  tone: "info",
});
</script>

<template>
  <div class="rin-alert" :data-tone="props.tone" role="status">
    <slot />
  </div>
</template>
