<script setup lang="ts">
import {
  AdminBatchBar,
  AdminBatchControls,
  AdminListState,
  useCachedList,
} from "@openrin/admin-sdk";
import type { AdminEntryListItemDTO, EntryType } from "@openrin/contracts";
import { RinButton, RinColumn, RinRow } from "@openrin/ui";
import { Archive, FilePlus2, Languages, RefreshCw, Send, Trash2 } from "lucide-vue-next";
import { computed, onMounted, watch } from "vue";
import { RouterLink, useRoute } from "vue-router";
import { entriesApi } from "./api.ts";
import BatchTranslateBanner from "./BatchTranslateBanner.vue";
import BatchTranslateDialog from "./BatchTranslateDialog.vue";
import EntryListRow from "./EntryListRow.vue";
import { checkStaleRenders, renderVersionState } from "./render-version.ts";
import { useEntriesBatchActions } from "./use-entries-batch-actions.ts";

const route = useRoute();
const entryType = computed<EntryType>(() => (route.meta.entryType === "page" ? "page" : "post"));

const {
  items,
  loading,
  hasLoaded,
  hydrateFromPeek,
  load: loadEntries,
  optimisticRemove,
} = useCachedList<AdminEntryListItemDTO>({
  peek: () => entriesApi.peekAdminEntries(entryType.value)?.items,
  fetch: async (force) => (await entriesApi.listAdminEntries(entryType.value, force)).items,
  errorMessage: () => t("adminEntries.loadFailed"),
});

const {
  t,
  batch,
  translateDialogOpen,
  scopedTranslateEntries,
  enabledLocales,
  defaultLocale,
  queueBound,
  translateJob,
  isTranslating,
  cancellingTranslate,
  translateDoneCount,
  translatePercent,
  canBatchPublish,
  canBatchUnpublish,
  selectedStaleCount,
  handleBatchTranslateStarted,
  cancelTranslation,
  runBatchEntries,
  confirmBatchDelete,
  getEntryMenuItems,
  loadTranslateMeta,
  openTranslateDialog,
  handleBatchRerender,
} = useEntriesBatchActions({ items, loadEntries, optimisticRemove });

onMounted(() => {
  void loadEntries();
  void loadTranslateMeta();
  void checkStaleRenders();
});

watch(entryType, () => {
  batch.exitSelection();
  if (!hydrateFromPeek()) {
    hasLoaded.value = false;
    items.value = [];
  }
  void loadEntries();
});
</script>

<template>
  <RinColumn :gap="5" :class="{ 'admin-has-batch-bar': batch.hasSelection.value }">
    <RinRow :gap="3" align="center" justify="between" wrap>
      <RinRow :gap="2" align="center" wrap>
        <AdminBatchControls
          :selecting="batch.selecting.value"
          :total="items.length"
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
          :disabled="renderVersionState.rerendering"
          @click="handleBatchRerender()"
        >
          <RefreshCw :size="14" />
          <span>
            {{
              renderVersionState.rerendering
                ? t("adminEntries.rerenderProgress", {
                    done: renderVersionState.progressDone,
                    total: renderVersionState.progressTotal,
                  })
                : renderVersionState.items.length > 0
                  ? t("adminEntries.rerenderStaleWithCount", { count: renderVersionState.items.length })
                  : t("adminEntries.rerenderStale")
            }}
          </span>
        </RinButton>
        <RinButton
          variant="secondary"
          size="sm"
          :disabled="isTranslating || items.length === 0"
          @click="openTranslateDialog()"
        >
          <Languages :size="14" />
          <span>
            {{
              isTranslating
                ? t("adminEntries.batchTranslating", {
                    done: translateDoneCount,
                    total: translateJob?.total ?? 0,
                  })
                : t("adminEntries.batchTranslate")
            }}
          </span>
        </RinButton>
      </RinRow>

      <RouterLink :to="`/entries/new?type=${entryType}`">
        <RinButton size="sm">
          <FilePlus2 :size="14" />
          <span>{{ entryType === "page" ? t("adminEntries.newPage") : t("adminEntries.newPost") }}</span>
        </RinButton>
      </RouterLink>
    </RinRow>

    <BatchTranslateBanner
      v-if="isTranslating"
      :job="translateJob"
      :done-count="translateDoneCount"
      :percent="translatePercent"
      :cancelling="cancellingTranslate"
      @cancel="cancelTranslation"
    />

    <AdminListState
      :loading="loading"
      :has-loaded="hasLoaded"
      :empty="items.length === 0"
      :empty-title="entryType === 'page' ? t('adminEntries.emptyPages') : t('adminEntries.emptyPosts')"
      layout="list-card"
    >
      <EntryListRow
        v-for="item in items"
        :key="item.id"
        :item="item"
        :selecting="batch.selecting.value"
        :selected="batch.isSelected(item.id)"
        :busy="batch.effectiveBusy.value"
        :menu-items="getEntryMenuItems(item)"
        @row-click="batch.handleItemClick(item.id, $event)"
        @toggle-select="(checked, ev) => batch.toggleItem(item.id, checked, ev)"
      />
    </AdminListState>

    <BatchTranslateDialog
      v-model:open="translateDialogOpen"
      :entries="items"
      :entry-type="entryType"
      :scoped-entries="scopedTranslateEntries"
      :enabled-locales="enabledLocales"
      :default-locale="defaultLocale"
      :queue-bound="queueBound"
      @started="handleBatchTranslateStarted"
    />

    <AdminBatchBar
      :open="batch.hasSelection.value"
      :selected-count="batch.selectedCount.value"
      :busy="batch.effectiveBusy.value"
      @clear="batch.clearSelection"
    >
      <template #actions>
        <RinButton
          v-if="canBatchPublish"
          type="button"
          variant="secondary"
          size="sm"
          :disabled="batch.effectiveBusy.value"
          @click="void runBatchEntries('publish')"
        >
          <Send :size="14" />
          <span>{{ t("adminEntries.batchPublish") }}</span>
        </RinButton>
        <RinButton
          v-if="canBatchUnpublish"
          type="button"
          variant="secondary"
          size="sm"
          :disabled="batch.effectiveBusy.value"
          @click="void runBatchEntries('unpublish')"
        >
          <Archive :size="14" />
          <span>{{ t("adminEntries.batchUnpublish") }}</span>
        </RinButton>
        <RinButton
          type="button"
          variant="secondary"
          size="sm"
          :disabled="batch.effectiveBusy.value"
          @click="openTranslateDialog([...batch.selectedItems.value])"
        >
          <Languages :size="14" />
          <span>{{ t("adminEntries.batchTranslateSelected") }}</span>
        </RinButton>
        <RinButton
          v-if="selectedStaleCount > 0"
          type="button"
          variant="secondary"
          size="sm"
          :disabled="batch.effectiveBusy.value"
          @click="void handleBatchRerender(batch.selectedItems.value.map((e) => e.id))"
        >
          <RefreshCw :size="14" />
          <span>{{ t("adminEntries.batchRerenderSelected") }}</span>
        </RinButton>
        <RinButton
          type="button"
          variant="danger"
          size="sm"
          :disabled="batch.effectiveBusy.value"
          @click="void confirmBatchDelete()"
        >
          <Trash2 :size="14" />
          <span>{{ t("adminEntries.batchDelete") }}</span>
        </RinButton>
      </template>
    </AdminBatchBar>
  </RinColumn>
</template>
