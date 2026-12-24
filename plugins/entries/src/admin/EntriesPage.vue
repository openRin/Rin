<script setup lang="ts">
import {
  AdminBatchBar,
  AdminBatchControls,
  AdminListState,
  AdminPagination,
} from "@openrin/admin-ui";
import { useAdminPaginatedList } from "@openrin/blog-admin";
import {
  ADMIN_ENTRY_SORTS,
  type AdminEntryListItemDTO,
  type AdminEntrySort,
  type EntryType,
} from "@openrin/blog-core/contracts";
import {
  RinButton,
  RinColumn,
  RinDropdownMenu,
  RinRow,
  RinSegmented,
  RinSelect,
  type RinSelectOption,
} from "@openrin/ui";
import {
  Archive,
  FilePlus2,
  Languages,
  MoreHorizontal,
  Pin,
  PinOff,
  Send,
  Trash2,
} from "lucide-vue-next";
import { computed, defineAsyncComponent, onMounted, ref, watch } from "vue";
import { entriesApi } from "./api.ts";
import BatchTranslateBanner from "./BatchTranslateBanner.vue";
import EntryListRow from "./EntryListRow.vue";
import StaleRendersBanner from "./StaleRendersBanner.vue";
import { useEntriesBatchActions } from "./use-entries-batch-actions.ts";

const BatchTranslateDialog = defineAsyncComponent(() => import("./BatchTranslateDialog.vue"));

const ENTRIES_PAGE_SIZE = 20;
const ENTRIES_SORT_STORAGE_KEY = "rin.admin.entries.sort";

function loadInitialSort(): AdminEntrySort {
  try {
    const raw = window.localStorage.getItem(ENTRIES_SORT_STORAGE_KEY);
    if (raw && (ADMIN_ENTRY_SORTS as readonly string[]).includes(raw)) {
      return raw as AdminEntrySort;
    }
  } catch {
    // ignore storage access errors in restricted browsing contexts
  }
  return "updated";
}

function persistSort(sort: AdminEntrySort): void {
  try {
    window.localStorage.setItem(ENTRIES_SORT_STORAGE_KEY, sort);
  } catch {
    // ignore storage access errors in restricted browsing contexts
  }
}

const typeFilter = ref<"all" | EntryType>("all");
const sortBy = ref<AdminEntrySort>(loadInitialSort());
const activeType = computed<EntryType | undefined>(() =>
  typeFilter.value === "all" ? undefined : typeFilter.value,
);
const typeFilterOptions = computed(() => [
  { value: "all", label: t("adminEntries.filterAll") },
  { value: "post", label: t("adminEntries.filterPosts") },
  { value: "page", label: t("adminEntries.filterPages") },
]);
const sortOptions = computed<RinSelectOption[]>(() => [
  { value: "updated", label: t("adminEntries.sortUpdated") },
  { value: "created", label: t("adminEntries.sortCreated") },
  { value: "published", label: t("adminEntries.sortPublished") },
]);

let clearSelection: () => void = () => {};
const {
  page,
  total,
  items,
  loading,
  hasLoaded,
  load: loadEntries,
  optimisticRemove,
  goToPage,
  handleAfterShrink: handleAfterDelete,
} = useAdminPaginatedList<AdminEntryListItemDTO>({
  pageSize: ENTRIES_PAGE_SIZE,
  peek: (limit, offset) =>
    entriesApi.peekAdminEntries(activeType.value, limit, offset, sortBy.value),
  fetch: (limit, offset, force) =>
    entriesApi.listAdminEntries(activeType.value, force, limit, offset, sortBy.value),
  errorMessage: () => t("adminEntries.loadFailed"),
  onPageChange: () => clearSelection(),
  hydrateOnPageChange: true,
  refillForce: true,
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
  canBatchPin,
  canBatchUnpin,
  batchMoreMenuItems,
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
clearSelection = batch.clearSelection;

watch(sortBy, (nextSort) => {
  persistSort(nextSort);
});

watch([typeFilter, sortBy], () => {
  clearSelection();
  if (page.value !== 1) void goToPage(1);
  else void loadEntries(true);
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
        <RinSegmented
          role="group"
          :aria-label="t('adminEditor.typeLabel')"
          :model-value="typeFilter"
          :options="typeFilterOptions"
          @update:model-value="typeFilter = $event as 'all' | EntryType"
        />
        <label class="sr-only" for="entries-sort">{{ t("adminEntries.sortLabel") }}</label>
        <RinSelect
          id="entries-sort"
          :model-value="sortBy"
          :options="sortOptions"
          size="sm"
          @update:model-value="sortBy = $event as AdminEntrySort"
        />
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

      <RouterLink
        :to="typeFilter === 'page' ? '/entries/new?type=page' : '/entries/new'"
        class="rin-button"
        data-variant="primary"
        data-size="sm"
      >
        <FilePlus2 :size="14" />
        <span>{{
          typeFilter === "page" ? t("adminEntries.newPage") : t("adminEntries.newPost")
        }}</span>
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
      :empty-title="
        typeFilter === 'page' ? t('adminEntries.emptyPages') : t('adminEntries.emptyPosts')
      "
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
          v-if="canBatchPin"
          type="button"
          variant="secondary"
          size="sm"
          :disabled="batch.effectiveBusy.value"
          @click="void runBatchEntries('pin')"
        >
          <Pin :size="14" />
          <span>{{ t("adminEntries.batchPin") }}</span>
        </RinButton>
        <RinButton
          v-if="canBatchUnpin"
          type="button"
          variant="secondary"
          size="sm"
          :disabled="batch.effectiveBusy.value"
          @click="void runBatchEntries('unpin')"
        >
          <PinOff :size="14" />
          <span>{{ t("adminEntries.batchUnpin") }}</span>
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
        <RinDropdownMenu
          v-if="batchMoreMenuItems.length > 0"
          :items="batchMoreMenuItems"
          align="end"
          :aria-label="t('common.moreActions')"
        >
          <template #trigger>
            <RinButton
              type="button"
              variant="secondary"
              size="sm"
              :disabled="batch.effectiveBusy.value"
            >
              <MoreHorizontal :size="14" />
              <span>{{ t("adminEntries.batchMore") }}</span>
            </RinButton>
          </template>
        </RinDropdownMenu>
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
