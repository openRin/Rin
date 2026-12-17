<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import type { PluginDeployStatusDTO } from "@openrin/contracts";
import { RinDialog } from "@openrin/ui";
import PluginDeploySection from "../PluginDeploySection.vue";

const open = defineModel<boolean>("open", { default: false });

const emit = defineEmits<{
  deployed: [];
  "status-change": [status: PluginDeployStatusDTO];
}>();

const { t } = useAdminI18n();
</script>

<template>
  <RinDialog
    v-model:open="open"
    size="lg"
    :title="t('adminPlugins.manageDialogTitle')"
    :description="t('adminPlugins.manageDialogDesc')"
  >
    <PluginDeploySection
      @deployed="emit('deployed')"
      @status-change="emit('status-change', $event)"
    />
  </RinDialog>
</template>
