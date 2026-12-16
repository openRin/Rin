<script setup lang="ts">
import type {
  AdminEntryListItemDTO,
  EntryBatchAction,
  EntryType,
  SupportedLocale,
} from "@openrin/contracts";
import { LOCALE_LABELS } from "@openrin/contracts";
import {
  confirmDialog,
  RinBadge,
  RinButton,
  RinCallout,
  RinCheckbox,
  RinColumn,
  RinDropdownMenu,
  type RinDropdownMenuItem,
  RinProgress,
  RinRow,
  toast,
} from "@openrin/ui";
import {
  Archive,
  ExternalLink,
  FilePlus2,
  Languages,
  Pencil,
  RefreshCw,
  Send,
  Trash2,
} from "lucide-vue-next";
import { computed, onMounted, ref, watch } from "vue";
import { RouterLink, useRoute, useRouter } from "vue-router";
import AdminBatchBar from "../components/AdminBatchBar.vue";
import AdminBatchControls from "../components/AdminBatchControls.vue";
import AdminListState from "../components/AdminListState.vue";
import BatchTranslateDialog from "../components/BatchTranslateDialog.vue";
import { useBatchSelection } from "../composables/useBatchSelection.ts";
import { useCachedList } from "../composables/useCachedList.ts";
import { apiClient } from "../lib/api-client.ts";
import { useAdminI18n } from "../lib/i18n.ts";
import {
  checkStaleRenders,
  isTranslationStale,
  isTranslationVersionOutdated,
  RENDER_VERSION,
  renderVersionState,
  runBatchRerender,
} from "../lib/render-version.ts";
import { toastApiError } from "../lib/ui-utils.ts";
import { useBatchTranslate } from "../lib/use-batch-translate.ts";

const route = useRoute();
const router = useRouter();
const { t } = useAdminI18n();
const entryType = computed<EntryType>(() => (route.meta.entryType === "page" ? "page" : "post"));

const translateDialogOpen = ref(false);
const scopedTranslateEntries = ref<AdminEntryListItemDTO[]>([]);
const enabledLocales = ref<SupportedLocale[]>(["zh-CN", "en"]);
const defaultLocale = ref<SupportedLocale>("zh-CN");

const {
  items,
  loading,
  hasLoaded,
  hydrateFromPeek,
  load: loadEntries,
  optimisticRemove,
} = useCachedList<AdminEntryListItemDTO>({
  peek: () => apiClient.peekAdminEntries(entryType.value)?.items,
  fetch: async () => (await apiClient.listAdminEntries(entryType.value)).items,
  errorMessage: () => t("adminEntries.loadFailed"),
});

const {
  queueBound,
  translateJob,
  isTranslating,
  cancelling: cancellingTranslate,
  translateDoneCount,
  translatePercent,
  applyStatus: applyTranslateStatus,
  handleBatchTranslateStarted,
  cancelTranslation,
} = useBatchTranslate({ onComplete: loadEntries });

const batch = useBatchSelection(items, {
  isBusy: () => renderVersionState.rerendering || isTranslating.value,
});
const canBatchPublish = computed(() =>
  batch.selectedItems.value.some((item) => item.status !== "published"),
);
const canBatchUnpublish = computed(() =>
  batch.selectedItems.value.some((item) => item.status !== "draft"),
);
const selectedStaleCount = computed(
  () =>
    batch.selectedItems.value.filter((item) =>
      item.translations.some((tr) => isTranslationStale(tr)),
    ).length,
);

function statusLabel(status: string): string {
  switch (status) {
    case "published":
      return t("adminEntries.statusPublished");
    case "archived":
      return t("adminEntries.statusArchived");
    default:
      return t("adminEntries.statusDraft");
  }
}

function statusTone(status: string): "success" | "warning" | "muted" {
  switch (status) {
    case "published":
      return "success";
    case "draft":
      return "warning";
    default:
      return "muted";
  }
}

function visibilityLabel(item: AdminEntryListItemDTO): string {
  if (item.status !== "published") {
    return t("adminEntries.visibilityPrivate");
  }
  return item.listed ? t("adminEntries.visibilityPublic") : t("adminEntries.visibilityUnlisted");
}

function visibilityTone(item: AdminEntryListItemDTO): "default" | "warning" | "muted" {
  if (item.status !== "published") {
    return "muted";
  }
  return item.listed ? "default" : "warning";
}

onMounted(() => {
  void loadEntries();
  void loadTranslateMeta();
});
watch(entryType, () => {
  batch.exitSelection();
  if (!hydrateFromPeek()) {
    hasLoaded.value = false;
    items.value = [];
  }
  void loadEntries();
});

async function handleDelete(id: number) {
  const ok = await optimisticRemove(id, () => apiClient.deleteEntry(id), {
    fallbackError: t("common.error"),
  });
  if (ok) batch.removeFromSelection(id);
}

async function runBatchEntries(action: EntryBatchAction) {
  const ids = batch.selectedItems.value.map((item) => item.id);
  if (ids.length === 0 || batch.effectiveBusy.value) return;
  batch.busy.value = true;
  try {
    const res = await apiClient.batchEntries({ ids, action });
    const affected = new Set(res.affectedIds.length > 0 ? res.affectedIds : ids);
    const nowIso = new Date().toISOString();
    if (action === "delete") {
      items.value = items.value.filter((item) => !affected.has(item.id));
      toast.success(t("adminEntries.batchDeleted", { count: res.affectedCount }));
    } else if (action === "publish") {
      items.value = items.value.map((item) =>
        affected.has(item.id)
          ? {
              ...item,
              status: "published",
              publishedAt: item.publishedAt ?? nowIso,
              updatedAt: nowIso,
            }
          : item,
      );
      toast.success(t("adminEntries.batchPublished", { count: res.affectedCount }));
    } else if (action === "unpublish") {
      items.value = items.value.map((item) =>
        affected.has(item.id) ? { ...item, status: "draft", updatedAt: nowIso } : item,
      );
      toast.success(t("adminEntries.batchUnpublished", { count: res.affectedCount }));
    }
    batch.clearSelection();
  } catch (err) {
    toastApiError(err, t("common.error"));
  } finally {
    batch.busy.value = false;
  }
}

async function confirmBatchDelete() {
  const ok = await confirmDialog({
    title: t("adminConfirm.batchDeleteEntriesTitle"),
    description: t("adminConfirm.batchDeleteEntriesDesc", { count: batch.selectedCount.value }),
    confirmLabel: t("adminEntries.batchDelete"),
    cancelLabel: t("common.cancel"),
    tone: "danger",
  });
  if (ok) await runBatchEntries("delete");
}

async function confirmDelete(item: AdminEntryListItemDTO) {
  const title = item.translations[0]?.title || item.slug;
  const ok = await confirmDialog({
    title: t("adminConfirm.deleteEntryTitle"),
    description: t("adminConfirm.deleteEntryDesc", { title }),
    confirmLabel: t("common.delete"),
    cancelLabel: t("common.cancel"),
    tone: "danger",
  });
  if (ok) {
    await handleDelete(item.id);
  }
}

function getEntryMenuItems(item: AdminEntryListItemDTO): RinDropdownMenuItem[] {
  const menu: RinDropdownMenuItem[] = [];
  if (item.status === "published") {
    const publicPath = `/${item.type === "post" ? "post/" : ""}${item.slug}`;
    menu.push({
      id: "open",
      label: t("common.openInNewTab"),
      icon: ExternalLink,
      onSelect: () => {
        window.open(publicPath, "_blank", "noopener,noreferrer");
      },
    });
  }
  menu.push({
    id: "translate",
    label: t("adminEntries.translateEntry"),
    icon: Languages,
    onSelect: () => {
      openTranslateDialog([item]);
    },
  });
  menu.push({
    id: "edit",
    label: t("common.edit"),
    icon: Pencil,
    onSelect: () => {
      void router.push(`/entries/${item.id}`);
    },
  });
  menu.push({
    id: "delete",
    label: t("common.delete"),
    icon: Trash2,
    tone: "danger",
    onSelect: () => {
      void confirmDelete(item);
    },
  });
  return menu;
}

async function loadTranslateMeta() {
  try {
    const [bootstrap, statusRes] = await Promise.all([
      apiClient.getSiteBootstrap(),
      apiClient.getBatchTranslateStatus(),
    ]);
    enabledLocales.value = bootstrap.site.i18n.enabledLocales;
    defaultLocale.value = bootstrap.site.i18n.defaultLocale;
    applyTranslateStatus(statusRes);
  } catch {
    // Ignore optional status bootstrap errors
  }
}

function openTranslateDialog(entries: AdminEntryListItemDTO[] = []) {
  scopedTranslateEntries.value = entries;
  translateDialogOpen.value = true;
}

async function handleBatchRerender(entryIds?: number[]) {
  await runBatchRerender(t, { entryIds, onComplete: loadEntries });
  if (entryIds?.length) {
    batch.clearSelection();
  }
}

onMounted(() => {
  void checkStaleRenders();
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

    <RinCallout v-if="isTranslating" tone="info" compact>
      <RinProgress
        spinning
        :value="translatePercent"
        :label="
          t('adminEntries.batchTranslating', {
            done: translateDoneCount,
            total: translateJob?.total ?? 0,
          })
        "
        :hint="
          translateJob?.mode === 'queue'
            ? t('adminEntries.batchTranslateQueueHint')
            : t('adminEntries.batchTranslateBrowserHint')
        "
      >
        <template #actions>
          <RinBadge :tone="translateJob?.mode === 'queue' ? 'success' : 'muted'">
            {{
              translateJob?.mode === "queue"
                ? t("adminEntries.batchTranslateModeQueue")
                : t("adminEntries.batchTranslateModeBrowser")
            }}
          </RinBadge>
          <RinButton
            type="button"
            variant="secondary"
            size="sm"
            :disabled="cancellingTranslate"
            @click="cancelTranslation"
          >
            {{ t("common.cancel") }}
          </RinButton>
        </template>
      </RinProgress>
    </RinCallout>

    <AdminListState
      :loading="loading"
      :has-loaded="hasLoaded"
      :empty="items.length === 0"
      :empty-title="entryType === 'page' ? t('adminEntries.emptyPages') : t('adminEntries.emptyPosts')"
      layout="list-card"
    >
      <div
        v-for="item in items"
        :key="item.id"
        class="admin-list-row admin-selectable-row"
        :data-selecting="batch.selecting.value ? 'true' : 'false'"
        :data-selected="batch.isSelected(item.id) ? 'true' : 'false'"
        style="padding: 1rem 1.25rem; flex-wrap: wrap;"
        @click="batch.handleItemClick(item.id, $event)"
      >
        <RinRow :gap="3" align="start" style="min-width: 0; flex: 1 1 0%;">
          <RinCheckbox
            v-if="batch.selecting.value"
            class="admin-select-checkbox"
            :model-value="batch.isSelected(item.id)"
            :disabled="batch.effectiveBusy.value"
            :aria-label="t('adminBatch.selectItem', { label: item.translations[0]?.title || item.slug })"
            @select="(checked, ev) => batch.toggleItem(item.id, checked, ev)"
          />
          <RinColumn :gap="1" style="min-width: 0; flex: 1 1 0%;">
            <RinRow :gap="2" align="center" wrap>
              <RouterLink :to="`/entries/${item.id}`" class="rin-text" data-size="sm" data-weight="semibold">
                {{ item.translations[0]?.title || item.slug }}
              </RouterLink>
              <RinBadge :tone="statusTone(item.status)">
                {{ statusLabel(item.status) }}
              </RinBadge>
              <RinBadge :tone="visibilityTone(item)">
                {{ visibilityLabel(item) }}
              </RinBadge>
              <RinBadge v-if="item.pinned" tone="accent">{{ t("adminEntries.pinned") }}</RinBadge>
            </RinRow>
            <RinRow :gap="2" align="center" wrap class="rin-text" data-size="xs" data-tone="muted">
              <code>/{{ item.type === "post" ? "post/" : "" }}{{ item.slug }}</code>
              <span>·</span>
              <span>{{ item.authorName }}</span>
              <span>·</span>
              <RinBadge
                v-for="tr in item.translations"
                :key="tr.locale"
                :tone="isTranslationStale(tr) ? 'warning' : 'default'"
                :title="isTranslationVersionOutdated(tr.renderVersion) ? t('adminEntries.renderVersionHint', { current: tr.renderVersion, latest: RENDER_VERSION }) : undefined"
              >
                {{
                  !isTranslationStale(tr)
                    ? LOCALE_LABELS[tr.locale]
                    : isTranslationVersionOutdated(tr.renderVersion)
                      ? `${LOCALE_LABELS[tr.locale]} · v${tr.renderVersion}`
                      : `${LOCALE_LABELS[tr.locale]} · ${t("adminEntries.renderFallback")}`
                }}
              </RinBadge>
            </RinRow>
          </RinColumn>
        </RinRow>

          <RinRow :gap="1" align="center">
            <RouterLink :to="`/entries/${item.id}`">
              <RinButton variant="ghost" size="sm" :title="t('common.edit')">
                <Pencil :size="15" />
              </RinButton>
            </RouterLink>
            <RinDropdownMenu :items="getEntryMenuItems(item)" :aria-label="t('common.moreActions')" />
          </RinRow>
      </div>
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
