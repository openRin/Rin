<script setup lang="ts">
import { formatIsoDateTime } from "@openrin/admin-runtime";
import {
  AdminBatchBar,
  AdminBatchControls,
  AdminListState,
  AdminPagination,
} from "@openrin/admin-ui";
import {
  RinButton,
  RinCallout,
  RinCard,
  RinCheckbox,
  RinColumn,
  RinImage,
  RinRow,
} from "@openrin/ui";
import { Copy, ExternalLink, FileWarning, RefreshCw, Trash2 } from "lucide-vue-next";
import { formatBytes } from "./media-formatters.ts";
import { UNEXPECTED_MEDIA_PAGE_SIZE, useUnexpectedMedia } from "./use-unexpected-media.ts";

const {
  t,
  loading,
  hasLoaded,
  storageBackend,
  scannedPrefix,
  truncated,
  rows,
  pagedRows,
  page,
  totalBytes,
  batch,
  goToPage,
  scan,
  copyKey,
  confirmDeleteOne,
  confirmBatchDelete,
} = useUnexpectedMedia();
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
            {{ t("adminMedia.unexpectedCountSize", { count: rows.length, size: formatBytes(totalBytes, true) }) }}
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
        :total="pagedRows.length"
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
        v-for="item in pagedRows"
        :key="item.key"
        variant="elevated"
        padding="md"
        class="admin-selectable-item"
        :data-selecting="batch.selecting.value ? 'true' : 'false'"
        :data-selected="batch.isSelected(item.id) ? 'true' : 'false'"
        @click="batch.handleItemClick(item.id, $event)"
      >
        <RinRow :gap="3" align="center" justify="between" wrap>
          <RinRow :gap="3" align="center" style="flex: 1 1 14rem; min-width: 0;">
            <RinCheckbox
              v-if="batch.selecting.value"
              class="admin-select-checkbox"
              :model-value="batch.isSelected(item.id)"
              :disabled="batch.busy.value"
              :aria-label="t('adminBatch.selectItem', { label: item.key })"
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
                <span>{{ formatBytes(item.sizeBytes, true) }}</span>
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

    <AdminPagination
      :page="page"
      :page-size="UNEXPECTED_MEDIA_PAGE_SIZE"
      :total="rows.length"
      :loading="loading"
      @change="goToPage"
    />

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
