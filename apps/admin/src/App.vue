<script setup lang="ts">
import { RinConfirmHost, RinToaster } from "@openrin/ui";
import { adminRootComponents } from "./lib/admin-plugins.ts";
</script>

<template>
  <RouterView />
  <RinToaster />
  <RinConfirmHost />
  <component v-for="(comp, idx) in adminRootComponents" :key="idx" :is="comp" />
</template>
