<script setup lang="ts">
import { RinConfirmHost, RinToaster } from "@openrin/ui";
import { onMounted } from "vue";
import { adminRootComponents } from "./lib/admin-plugins.ts";
import { apiClient } from "./lib/api-client.ts";

onMounted(() => {
  void apiClient.getSiteBootstrap().catch(() => {});
});
</script>

<template>
  <RouterView />
  <RinToaster />
  <RinConfirmHost />
  <component v-for="(comp, idx) in adminRootComponents" :key="idx" :is="comp" />
</template>
