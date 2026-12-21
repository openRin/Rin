<script setup lang="ts">
import { onMounted } from "vue";
import SiteMirrorCard from "./SiteMirrorCard.vue";
import { useMirrorSync } from "./use-mirror-sync.ts";

const { mirrorStatus, syncingMirror, loadMirrorStatus, triggerMirrorSync } = useMirrorSync();

onMounted(() => {
  void loadMirrorStatus(true);
});
</script>

<template>
  <SiteMirrorCard
    :status="mirrorStatus ?? null"
    :syncing="syncingMirror"
    @sync="triggerMirrorSync"
  />
</template>
