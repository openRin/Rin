<script setup lang="ts">
import { adminRootComponents, coreApi } from "@openrin/admin-sdk";
import { RinConfirmHost, RinToaster } from "@openrin/ui";
import { onMounted } from "vue";

onMounted(() => {
  void coreApi.getSiteBootstrap().catch(() => {});
});
</script>

<template>
  <RouterView />
  <RinToaster />
  <RinConfirmHost />
  <component v-for="(comp, idx) in adminRootComponents" :key="idx" :is="comp" />
</template>
