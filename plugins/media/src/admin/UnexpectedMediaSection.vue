<script setup lang="ts">
import {
  copyWithToast,
  formatIsoDateTime,
  toastApiError,
  useAdminI18n,
  useBatchSelection,
} from "@openrin/admin-runtime";
import { AdminBatchBar, AdminBatchControls, AdminListState } from "@openrin/admin-ui";
import type { UnexpectedMediaFileDTO } from "@openrin/contracts";
import {
  confirmDialog,
  RinBadge,
  RinButton,
  RinCallout,
  RinCard,
  RinCheckbox,
  RinColumn,
  RinImage,
  RinRow,
  toast,
} from "@openrin/ui";
import { Copy, ExternalLink, FileWarning, RefreshCw, Trash2 } from "lucide-vue-next";
import { computed, onMounted, ref } from "vue";
import { mediaApi } from "./api.ts";

interface UnexpectedMediaRow extends UnexpectedMediaFileDTO {
  id: string;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

const { t } = useAdminI18n();
const loading = ref(false);
const hasLoaded = ref(false);
const storageBackend = ref<"r2" | "s3" | "none">("none");
const scannedPrefix = ref("");
const truncated = ref(false);
const rawItems = ref<UnexpectedMediaFileDTO[]>([]);

const rows = computed<UnexpectedMediaRow[]>(() =>
  rawItems.value.map((item) => ({ ...item, id: item.key })),
);
const totalBytes = computed(() => rawItems.value.reduce((acc, item) => acc + item.sizeBytes, 0));

const batch = useBatchSelection(rows);

async function scan(force = false) {
  loading.value = true;
  try {
    const res = await mediaApi.listUnexpectedMedia(force);
    rawItems.value = res.items;
    storageBackend.value = res.storageBackend;
    scannedPrefix.value = res.prefix || "/";
    truncated.value = res.truncated;
    hasLoaded.value = true;
    batch.pruneSelection();
  } catch (err) {
    toastApiError(err, t("common.error"));
  } finally {
    loading.value = false;
  }
}

onMounted(() => {
  void scan(false);
});

async function copyKey(key: string) {
  await copyWithToast(key, {
    success: t("common.copied"),
    error: t("common.copyFailed"),
  });
}

async function confirmDeleteOne(item: UnexpectedMediaFileDTO) {
  const ok = await confirmDialog({
    title: t("adminMedia.unexpectedDeleteTitle"),
    description: t("adminMedia.unexpectedDeleteDesc", { key: item.key }),
    confirmLabel: t("common.delete"),
    cancelLabel: t("common.cancel"),
    tone: "danger",
  });
  if (!ok) return;
  await executeDelete([item.key], false);
}

async function confirmBatchDelete() {
  const keys = batch.selectedItems.value.map((item) => item.key);
  if (keys.length === 0 || batch.effectiveBusy.value) return;
  const ok = await confirmDialog({
    title: t("adminMedia.unexpectedBatchDeleteTitle"),
    description: t("adminMedia.unexpectedBatchDeleteDesc", { count: keys.length }),
    confirmLabel: t("adminMedia.batchDelete"),
    cancelLabel: t("common.cancel"),
    tone: "danger",
  });
  if (!ok) return;
  await executeDelete(keys, true);
}

async function executeDelete(keys: string[], isBatch: boolean) {
  batch.busy.value = true;
  try {
    const res = await mediaApi.deleteUnexpectedMedia(keys);
    const removed = new Set(res.deletedKeys);
    rawItems.value = rawItems.value.filter((item) => !removed.has(item.key));
    if (isBatch) batch.clearSelection();
    else if (keys[0]) batch.removeFromSelection(keys[0]);

    if (res.deletedCount > 0) {
      toast.success(
        isBatch
          ? t("adminMedia.unexpectedDeletedBatch", { count: res.deletedCount })
          : t("adminMedia.unexpectedDeletedOne"),
      );
    }
    if (res.skippedIndexedKeys.length > 0) {
      toast.info(
        t("adminMedia.unexpectedSkippedIndexed", { count: res.skippedIndexedKeys.length }),
      );
    }
  } catch (err) {
    toastApiError(err, t("common.error"));
  } finally {
    batch.busy.value = false;
  }
}
</script>

<template>
  <RinColumn :gap="4" :class="{ 'admin-has-batch-bar': batch.hasSelection.value }">
    <RinCallout v-if="hasLoaded && storageBackend === 'none'" tone="warning" compact>
      {{ t("adminMedia.unexpectedStorageUnbound") }}
    </RinCallout>

    <RinCallout v-else-if="hasLoaded" tone="info" compact>
      <RinRow align="center" justify="between" :gap="3" wrap>
        <RinColumn :gap="1">
          <span class="rin-text" data-size="xs">
            {{ t("adminMedia.unexpectedBanner", { backend: storageBackend.toUpperCase(), prefix: scannedPrefix }) }}
          </span>
          <span class="rin-text" data-size="xs" data-tone="muted">
            {{ t("adminMedia.unexpectedCountSize", { count: rows.length, size: formatBytes(totalBytes) }) }}
            <template v-if="truncated"> {{ t("adminMedia.unexpectedTruncated") }}</template>
          </span>
        </RinColumn>
        <RinButton variant="secondary" size="sm" :disabled="loading" @click="void scan(true)">
          <RefreshCw :size="14" />
          <span>{{ t("adminMedia.unexpectedRescan") }}</span>
        </RinButton>
      </RinRow>
    </RinCallout>

    <RinRow v-if="rows.length > 0" align="center" justify="end" :gap="2">
      <AdminBatchControls
        :selecting="batch.selecting.value"
        :total="rows.length"
        :selected-count="batch.selectedCount.value"
        :all-selected="batch.allSelected.value"
        :some-selected="batch.someSelected.value"
        :disabled="batch.effectiveBusy.value"
        @enter="batch.enterSelection"
        @exit="batch.exitSelection"
        @toggle-all="batch.toggleAll"
      />
    </RinRow>

    <AdminListState
      :loading="loading"
      :has-loaded="hasLoaded"
      :empty="rows.length === 0"
      :loading-text="t('common.loading')"
      :empty-title="t('adminMedia.unexpectedEmpty')"
    >
      <RinCard
        v-for="item in rows"
        :key="item.key"
        variant="elevated"
        padding="md"
        class="admin-selectable-item"
        :data-selecting="batch.selecting.value ? 'true' : 'false'"
        :data-selected="batch.isSelected(item.id) ? 'true' : 'false'"
        @click="batch.handleItemClick(item.id, $event)"
      >
        <RinRow :gap="3" align="center" justify="between" wrap>
          <RinRow :gap="3" align="center" style="flex: 1 1 0%; min-width: 0;">
            <RinCheckbox
              v-if="batch.selecting.value"
              class="admin-select-checkbox"
              :model-value="batch.isSelected(item.id)"
              :disabled="batch.busy.value"
              @select="(checked, ev) => batch.toggleItem(item.id, checked, ev)"
            />
            <div class="admin-unexpected-thumb">
              <RinImage v-if="item.isImage" :src="item.url" :alt="item.key" fit="cover" />
              <FileWarning v-else :size="18" />
            </div>
            <RinColumn :gap="1" style="flex: 1 1 0%; min-width: 0;">
              <span class="rin-text" data-size="sm" data-weight="medium" data-truncate="true">
                {{ item.key }}
              </span>
              <RinRow :gap="2" align="center" wrap class="rin-text" data-size="xs" data-tone="muted">
                <RinBadge tone="muted">{{ item.storageBackend.toUpperCase() }}</RinBadge>
                <span>{{ formatBytes(item.sizeBytes) }}</span>
                <span>{{ item.guessedMimeType }}</span>
                <span v-if="item.lastModified">{{ formatIsoDateTime(item.lastModified) }}</span>
              </RinRow>
            </RinColumn>
          </RinRow>

          <RinRow :gap="1" align="center" style="flex-shrink: 0;">
            <RinButton
              variant="ghost"
              size="sm"
              :title="t('adminMedia.unexpectedCopyKey')"
              :aria-label="t('adminMedia.unexpectedCopyKey')"
              @click.stop="void copyKey(item.key)"
            >
              <Copy :size="14" />
            </RinButton>
            <RinButton
              variant="ghost"
              size="sm"
              :title="t('common.openInNewTab')"
              :aria-label="t('common.openInNewTab')"
              as="a"
              :href="item.url"
              target="_blank"
              rel="noopener noreferrer"
              @click.stop
            >
              <ExternalLink :size="14" />
            </RinButton>
            <RinButton
              variant="ghost"
              size="sm"
              :disabled="batch.busy.value"
              :title="t('common.delete')"
              :aria-label="t('common.delete')"
              @click.stop="void confirmDeleteOne(item)"
            >
              <Trash2 :size="14" />
            </RinButton>
          </RinRow>
        </RinRow>
      </RinCard>
    </AdminListState>

    <AdminBatchBar
      :open="batch.hasSelection.value"
      :selected-count="batch.selectedCount.value"
      :label="t('adminMedia.unexpectedSelectedCount', { count: batch.selectedCount.value })"
      :busy="batch.busy.value"
      @clear="batch.clearSelection"
    >
      <template #actions>
        <RinButton
          type="button"
          variant="danger"
          size="sm"
          :disabled="batch.busy.value"
          @click="void confirmBatchDelete()"
        >
          <Trash2 :size="14" />
          <span>{{ t("adminMedia.batchDelete") }}</span>
        </RinButton>
      </template>
    </AdminBatchBar>
  </RinColumn>
</template>

<style scoped lang="less">
.admin-unexpected-thumb {
  width: 44px;
  height: 44px;
  border-radius: var(--rin-radius-md);
  border: 1px solid var(--rin-border);
  background: var(--rin-surface-muted);
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  flex-shrink: 0;
  color: var(--rin-text-muted);
}
</style>
