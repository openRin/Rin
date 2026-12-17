<script setup lang="ts">
import { adminRootComponents, coreApi } from "@openrin/admin-runtime";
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
  <component v-for="item in adminRootComponents" :key="item.id" :is="item.component" />
</template>
