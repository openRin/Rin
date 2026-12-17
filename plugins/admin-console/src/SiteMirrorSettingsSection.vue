<script setup lang="ts">
import { type SettingsFormState, useMirrorSync } from "@openrin/admin-sdk";
import { onMounted } from "vue";
import SiteMirrorCard from "./SiteMirrorCard.vue";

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
