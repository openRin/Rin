<script setup lang="ts">
import { RinConfirmHost, RinToaster } from "@openrin/ui";
</script>

<template>
  <RouterView />
  <RinToaster />
  <RinConfirmHost />
</template>
