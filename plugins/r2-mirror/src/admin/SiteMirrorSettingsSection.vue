<script setup lang="ts">
import type { SettingsFormState } from "@openrin/admin-runtime";
import { onMounted } from "vue";
import R2CacheSettingsSection from "./R2CacheSettingsSection.vue";
import SiteMirrorCard from "./SiteMirrorCard.vue";
import { useMirrorSync } from "./use-mirror-sync.ts";

const props = defineProps<{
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
  <R2CacheSettingsSection v-if="props.form" :form="props.form" />
</template>
