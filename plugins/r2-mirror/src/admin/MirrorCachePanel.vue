<script setup lang="ts">
import { taskSummaryState } from "@openrin/admin-runtime";
import { computed, onMounted, watch } from "vue";
import SiteMirrorCard from "./SiteMirrorCard.vue";
import { useMirrorSync } from "./use-mirror-sync.ts";

const { mirrorStatus, syncingMirror, loadMirrorStatus, triggerMirrorSync } = useMirrorSync();

const activeMirrorJob = computed(
  () => taskSummaryState.activeJobs.find((j) => j.type === "mirror:sync") ?? null,
);
const effectiveSyncing = computed(
  () =>
    syncingMirror.value ||
    activeMirrorJob.value?.status === "running" ||
    activeMirrorJob.value?.status === "queued",
);

watch(
  [
    () => activeMirrorJob.value?.id ?? "",
    () => activeMirrorJob.value?.status ?? "",
    () => activeMirrorJob.value?.completed ?? 0,
    () => taskSummaryState.serverTime,
  ],
  () => {
    void loadMirrorStatus(true);
  },
);

onMounted(() => {
  void loadMirrorStatus(true);
});
</script>

<template>
  <SiteMirrorCard
    :status="mirrorStatus ?? null"
    :syncing="effectiveSyncing"
    @sync="triggerMirrorSync"
  />
</template>
