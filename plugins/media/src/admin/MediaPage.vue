<script setup lang="ts">
import "./media.less";
import { AdminBatchBar, AdminBatchControls, AdminListState } from "@openrin/admin-ui";
import {
  RinButton,
  RinCallout,
  RinColumn,
  RinDialog,
  RinDropdownMenu,
  RinFileUpload,
  RinProgress,
  RinRow,
  RinSegmented,
} from "@openrin/ui";
import { Layers, Sparkles, Trash2, Upload } from "lucide-vue-next";
import { defineAsyncComponent } from "vue";
import MediaAssetCard from "./MediaAssetCard.vue";
import { type MediaFilterType, useMediaPage } from "./use-media-page.ts";

const MediaBlurHashDialog = defineAsyncComponent(() => import("./MediaBlurHashDialog.vue"));
const MediaVariantsDialog = defineAsyncComponent(() => import("./MediaVariantsDialog.vue"));
const UnexpectedMediaSection = defineAsyncComponent(() => import("./UnexpectedMediaSection.vue"));

const {
  t,
  uploading,
  uploadDialogOpen,
  cleaning,
  compressing,
  compressDone,
  compressTotal,
  variantsDialogOpen,
  filter,
  hasMore,
  isAdminUser,
  filterOptions,
  assets,
  loading,
  hasLoaded,
  filteredAssets,
  visibleAssets,
  batch,
  selectedCompressibleIds,
  activeVariantsAsset,
  pendingCompressCount,
  toolbarMenuItems,
  loadMore,
  openVariantsDialog,
  runBatchCompress,
  handleFiles,
  copyMarkdown,
  confirmBatchDelete,
  handleBatchCompressSelected,
  blurhashBackfill,
  getMediaMenuItems,
} = useMediaPage();
</script>

<template>
  <RinColumn :gap="6" :class="{ 'admin-has-batch-bar': batch.hasSelection.value }">
    <RinRow :gap="2" align="center" justify="between" wrap>
      <RinSegmented
        v-if="assets.length > 0 || isAdminUser"
        :model-value="filter"
        :options="filterOptions"
        @update:model-value="filter = $event as MediaFilterType"
      />
      <span v-else />

      <RinRow :gap="2" align="center" wrap>
        <RinButton
          v-if="filter !== 'unexpected'"
          size="sm"
          :disabled="uploading"
          @click="uploadDialogOpen = true"
        >
          <Upload :size="14" />
          <span>{{ uploading ? t("adminMedia.uploading") : t("adminEditor.uploadImage") }}</span>
        </RinButton>
        <template v-if="filter !== 'unexpected' && (assets.length > 0 || isAdminUser)">
          <AdminBatchControls
            :selecting="batch.selecting.value"
            :total="visibleAssets.length"
            :selected-count="batch.selectedCount.value"
            :all-selected="batch.allSelected.value"
            :some-selected="batch.someSelected.value"
            :disabled="batch.effectiveBusy.value"
            @enter="batch.enterSelection"
            @exit="batch.exitSelection"
            @toggle-all="batch.toggleAll"
          />
          <RinButton
            variant="secondary"
            size="sm"
            :disabled="compressing || cleaning || pendingCompressCount === 0"
            @click="runBatchCompress(false)"
          >
            <Layers :size="14" />
            <span>
              {{
                compressing
                  ? t("adminMedia.compressingProgress", { done: compressDone, total: compressTotal })
                  : t("adminMedia.compressAll", { count: pendingCompressCount })
              }}
            </span>
          </RinButton>
          <RinButton
            variant="secondary"
            size="sm"
            :disabled="compressing || cleaning || blurhashBackfill.running.value"
            @click="blurhashBackfill.openDialog()"
          >
            <Sparkles :size="14" />
            <span>{{ t("adminMedia.blurhashAction") }}</span>
          </RinButton>
          <RinDropdownMenu :items="toolbarMenuItems" :aria-label="t('common.moreActions')" />
        </template>
      </RinRow>
    </RinRow>

    <RinCallout v-if="compressing" tone="info" compact>
      <RinProgress
        spinning
        :indeterminate="compressTotal === 0"
        :value="compressTotal > 0 ? Math.round((compressDone / compressTotal) * 100) : 0"
        :label="t('adminMedia.compressingProgress', { done: compressDone, total: compressTotal })"
      />
    </RinCallout>

    <UnexpectedMediaSection v-if="filter === 'unexpected'" />

    <AdminListState
      v-else
      :loading="loading"
      :has-loaded="hasLoaded"
      :empty="filteredAssets.length === 0"
      :empty-title="
        filter === 'unused' && assets.length > 0
          ? t('adminMedia.emptyUnused')
          : assets.length > 0
            ? t('adminMedia.emptyFiltered')
            : t('adminMedia.empty')
      "
      layout="grid"
      :cols="3"
      :gap="4"
    >
      <MediaAssetCard
        v-for="asset in visibleAssets"
        :key="asset.id"
        :asset="asset"
        :selecting="batch.selecting.value"
        :selected="batch.isSelected(asset.id)"
        :busy="batch.effectiveBusy.value"
        :menu-items="getMediaMenuItems(asset)"
        @item-click="batch.handleItemClick(asset.id, $event)"
        @toggle-select="(checked, ev) => batch.toggleItem(asset.id, checked, ev)"
        @open-variants="openVariantsDialog(asset)"
        @copy-markdown="copyMarkdown(asset)"
      />
    </AdminListState>

    <RinRow
      v-if="filter !== 'unexpected' && hasMore"
      :gap="3"
      align="center"
      justify="center"
      wrap
    >
      <span class="rin-text" data-size="xs" data-tone="muted">
        {{
          t("adminMedia.showingCount", {
            shown: visibleAssets.length,
            total: filteredAssets.length,
          })
        }}
      </span>
      <RinButton type="button" size="sm" variant="secondary" @click="loadMore">
        {{ t("adminMedia.loadMore") }}
      </RinButton>
    </RinRow>

    <RinDialog
      v-model:open="uploadDialogOpen"
      :title="t('adminEditor.uploadImage')"
      size="md"
    >
      <RinFileUpload
        variant="dropzone"
        accept="image/*"
        multiple
        :loading="uploading"
        :label="uploading ? t('adminMedia.uploading') : t('adminMedia.uploadPrompt')"
        @select="handleFiles"
      />
    </RinDialog>

    <MediaVariantsDialog
      v-if="variantsDialogOpen"
      v-model:open="variantsDialogOpen"
      :asset="activeVariantsAsset"
      :compressing="compressing || cleaning"
      @recompress="runBatchCompress(true, [$event.id])"
    />

    <MediaBlurHashDialog
      v-if="blurhashBackfill.open.value"
      v-model:open="blurhashBackfill.open.value"
      :checking="blurhashBackfill.checking.value"
      :running="blurhashBackfill.running.value"
      :schema-ready="blurhashBackfill.schemaReady.value"
      :total-missing="blurhashBackfill.totalMissing.value"
      :done-count="blurhashBackfill.doneCount.value"
      :updated-count="blurhashBackfill.updatedCount.value"
      :failed-count="blurhashBackfill.failedCount.value"
      :finished="blurhashBackfill.finished.value"
      :progress-pct="blurhashBackfill.progressPct.value"
      @start="void blurhashBackfill.startBackfill()"
      @cancel="blurhashBackfill.requestCancel()"
    />

    <AdminBatchBar
      :open="batch.hasSelection.value"
      :selected-count="batch.selectedCount.value"
      :busy="batch.effectiveBusy.value"
      @clear="batch.clearSelection"
    >
      <template #actions>
        <RinButton
          v-if="selectedCompressibleIds.length > 0"
          type="button"
          variant="secondary"
          size="sm"
          :disabled="batch.effectiveBusy.value"
          @click="void handleBatchCompressSelected()"
        >
          <Layers :size="14" />
          <span>{{ t("adminMedia.batchCompress") }}</span>
        </RinButton>
        <RinButton
          type="button"
          variant="danger"
          size="sm"
          :disabled="batch.effectiveBusy.value"
          @click="void confirmBatchDelete()"
        >
          <Trash2 :size="14" />
          <span>{{ t("adminMedia.batchDelete") }}</span>
        </RinButton>
      </template>
    </AdminBatchBar>
  </RinColumn>
</template>
