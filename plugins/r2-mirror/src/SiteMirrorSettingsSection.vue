<script setup lang="ts">
import type { SettingsFormState } from "@openrin/admin-runtime";
import { onMounted } from "vue";
import SiteMirrorCard from "./SiteMirrorCard.vue";
import { useMirrorSync } from "./use-mirror-sync.ts";

defineProps<{
  form?: SettingsFormState;
}>();

const { mirrorStatus, syncingMirror, loadMirrorStatus, triggerMirrorSync } = useMirrorSync();

onMounted(() => {
  void loadMirrorStatus();
});
</script>

<template>
  <SiteMirrorCard
    :status="mirrorStatus ?? null"
    :syncing="syncingMirror"
    @sync="triggerMirrorSync"
  />
</template>
