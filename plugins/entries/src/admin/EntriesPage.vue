<script setup lang="ts">
import { useCachedList } from "@openrin/admin-runtime";
import {
  AdminBatchBar,
  AdminBatchControls,
  AdminListState,
  AdminPagination,
} from "@openrin/admin-ui";
import type { AdminEntryListItemDTO } from "@openrin/blog-core/contracts";
import { RinButton, RinColumn, RinRow } from "@openrin/ui";
import { Archive, FilePlus2, Languages, Send, Trash2 } from "lucide-vue-next";
import { computed, defineAsyncComponent, onMounted, ref } from "vue";
import { entriesApi } from "./api.ts";
import BatchTranslateBanner from "./BatchTranslateBanner.vue";
import EntryListRow from "./EntryListRow.vue";
import StaleRendersBanner from "./StaleRendersBanner.vue";
import { useEntriesBatchActions } from "./use-entries-batch-actions.ts";

const BatchTranslateDialog = defineAsyncComponent(() => import("./BatchTranslateDialog.vue"));

const ENTRIES_PAGE_SIZE = 20;

const page = ref(1);
const total = ref(0);
const totalPages = computed(() => Math.max(1, Math.ceil(total.value / ENTRIES_PAGE_SIZE)));
const offsetForPage = () => (page.value - 1) * ENTRIES_PAGE_SIZE;

const {
  items,
  loading,
  hasLoaded,
  hydrateFromPeek,
  load: loadEntries,
  optimisticRemove,
} = useCachedList<AdminEntryListItemDTO>({
  peek: () => {
    const cached = entriesApi.peekAdminEntries(undefined, ENTRIES_PAGE_SIZE, offsetForPage());
    if (cached) total.value = cached.total ?? cached.items.length;
    return cached?.items;
  },
  fetch: async (force) => {
    const res = await entriesApi.listAdminEntries(
      undefined,
      force,
      ENTRIES_PAGE_SIZE,
      offsetForPage(),
    );
    total.value = res.total ?? res.items.length;
    return res.items;
  },
  errorMessage: () => t("adminEntries.loadFailed"),
});

async function goToPage(nextPage: number) {
  const clamped = Math.max(1, Math.min(totalPages.value, Math.floor(nextPage)));
  if (clamped === page.value) return;
  page.value = clamped;
  batch.clearSelection();
  hydrateFromPeek();
  await loadEntries();
}

async function handleAfterDelete(deletedCount: number) {
  total.value = Math.max(0, total.value - deletedCount);
  if (items.value.length === 0 && page.value > 1) {
    await goToPage(page.value - 1);
  } else if (total.value > items.value.length && items.value.length < ENTRIES_PAGE_SIZE) {
    await loadEntries(true);
  }
}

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
  handleBatchTranslateStarted,
  cancelTranslation,
  runBatchEntries,
  confirmBatchDelete,
  getEntryMenuItems,
  loadTranslateMeta,
  openTranslateDialog,
} = useEntriesBatchActions({
  items,
  loadEntries,
  optimisticRemove,
  onAfterDelete: handleAfterDelete,
});

onMounted(() => {
  void loadEntries();
  void loadTranslateMeta();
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

      <RouterLink to="/entries/new">
        <RinButton size="sm">
          <FilePlus2 :size="14" />
          <span>{{ t("adminEntries.newPost") }}</span>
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

    <StaleRendersBanner />

    <AdminListState
      :loading="loading"
      :has-loaded="hasLoaded"
      :empty="items.length === 0"
      :empty-title="t('adminEntries.emptyPosts')"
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

    <AdminPagination
      :page="page"
      :page-size="ENTRIES_PAGE_SIZE"
      :total="total"
      :loading="loading"
      @change="void goToPage($event)"
    />

    <BatchTranslateDialog
      v-if="translateDialogOpen"
      v-model:open="translateDialogOpen"
      :entries="items"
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
