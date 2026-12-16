<script setup lang="ts">
import type { PluginPurgePreviewDTO } from "@openrin/contracts";
import { RinBadge, RinButton, RinColumn, RinDialog, RinInput, RinRow, toast } from "@openrin/ui";
import { AlertTriangle } from "lucide-vue-next";
import { computed, ref, watch } from "vue";
import { apiClient } from "../lib/api-client.ts";
import { useAdminI18n } from "../lib/i18n.ts";

const open = defineModel<boolean>("open", { default: false });

const props = defineProps<{
  pluginId: string | null;
  pluginName?: string;
}>();

const emit = defineEmits<{
  purged: [pluginId: string];
}>();

const { t } = useAdminI18n();
const loading = ref(false);
const purging = ref(false);
const confirmInput = ref("");
const preview = ref<PluginPurgePreviewDTO | null>(null);

const canConfirm = computed(
  () => Boolean(props.pluginId) && confirmInput.value.trim() === props.pluginId,
);

watch(
  () => [open.value, props.pluginId] as const,
  async ([isOpen, id]) => {
    confirmInput.value = "";
    preview.value = null;
    if (!isOpen || !id) return;
    loading.value = true;
    try {
      preview.value = await apiClient.getPluginPurgePreview(id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("adminModules.purgePreviewError"));
    } finally {
      loading.value = false;
    }
  },
  { immediate: true },
);

async function handlePurge() {
  if (!props.pluginId || !canConfirm.value) return;
  purging.value = true;
  try {
    await apiClient.purgePluginData(props.pluginId);
    toast.success(t("adminModules.purgeSuccess", { id: props.pluginId }));
    const id = props.pluginId;
    open.value = false;
    emit("purged", id);
  } catch (err) {
    toast.error(err instanceof Error ? err.message : t("adminModules.purgeError"));
  } finally {
    purging.value = false;
  }
}
</script>

<template>
  <RinDialog
    v-model:open="open"
    :title="t('adminModules.purgeDialogTitle', { name: pluginName || pluginId || '' })"
    size="md"
  >
    <RinColumn :gap="4">
      <div class="purge-warning-banner">
        <AlertTriangle :size="18" class="purge-warning-icon" />
        <span>{{ t("adminModules.purgeWarning") }}</span>
      </div>

      <div v-if="loading" class="purge-loading">
        {{ t("common.loading") }}
      </div>

      <RinColumn v-else-if="preview" :gap="3" class="purge-summary">
        <RinRow justify="between" align="center">
          <span class="purge-label">{{ t("adminModules.ownedTables") }}</span>
          <RinBadge tone="muted">{{ preview.tables.length }}</RinBadge>
        </RinRow>
        <div v-if="preview.tables.length > 0" class="purge-list">
          <div v-for="tbl in preview.tables" :key="tbl.name" class="purge-table-item">
            <code>{{ tbl.name }}</code>
            <span class="purge-rows">{{ tbl.rowCount }}</span>
          </div>
        </div>

        <RinRow justify="between" align="center">
          <span class="purge-label">{{ t("adminModules.kvEntries") }}</span>
          <RinBadge tone="muted">{{ preview.kvCount }}</RinBadge>
        </RinRow>

        <RinRow justify="between" align="center">
          <span class="purge-label">{{ t("adminModules.migrationRecords") }}</span>
          <RinBadge tone="muted">{{ preview.migrationNames.length }}</RinBadge>
        </RinRow>

        <RinRow justify="between" align="center">
          <span class="purge-label">{{ t("adminModules.pluginConfigStored") }}</span>
          <RinBadge :tone="preview.hasConfig ? 'warning' : 'muted'">
            {{ preview.hasConfig ? t("adminModules.yes") : t("adminModules.no") }}
          </RinBadge>
        </RinRow>
      </RinColumn>

      <RinInput
        id="purge-confirm-id"
        v-model="confirmInput"
        :label="t('adminModules.purgeConfirmLabel', { id: pluginId || '' })"
        :placeholder="pluginId || ''"
      />

      <RinRow justify="end" :gap="2" class="purge-actions">
        <RinButton variant="secondary" @click="open = false">
          {{ t("common.cancel") }}
        </RinButton>
        <RinButton
          variant="danger"
          :loading="purging"
          :disabled="!canConfirm"
          @click="handlePurge"
        >
          {{ t("adminModules.purgeAction") }}
        </RinButton>
      </RinRow>
    </RinColumn>
  </RinDialog>
</template>

<style scoped lang="less">
.purge-warning-banner {
  display: flex;
  align-items: flex-start;
  gap: var(--rin-space-2);
  padding: var(--rin-space-3);
  border-radius: var(--rin-radius-md);
  background: color-mix(in srgb, var(--rin-danger) 10%, transparent);
  color: var(--rin-danger);
  font-size: 0.875rem;
  line-height: 1.45;
}

.purge-warning-icon {
  flex-shrink: 0;
  margin-top: 2px;
}

.purge-loading {
  font-size: 0.875rem;
  color: var(--rin-text-muted);
}

.purge-summary {
  padding: var(--rin-space-3);
  border: 1px solid var(--rin-border);
  border-radius: var(--rin-radius-md);
  background: var(--rin-bg);
}

.purge-label {
  font-size: 0.875rem;
  color: var(--rin-text-muted);
}

.purge-list {
  display: flex;
  flex-direction: column;
  gap: var(--rin-space-1);
  padding-left: var(--rin-space-2);
}

.purge-table-item {
  display: flex;
  justify-content: space-between;
  font-size: 0.8125rem;
  color: var(--rin-text);
}

.purge-rows {
  color: var(--rin-text-muted);
}

.purge-actions {
  padding-top: var(--rin-space-2);
  border-top: 1px solid var(--rin-border);
}
</style>
