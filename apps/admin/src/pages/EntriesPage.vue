<script setup lang="ts">
import {
  type AdminEntryListItemDTO,
  type EntryType,
  LOCALE_LABELS,
  type SupportedLocale,
} from "@openrin/contracts";
import {
  confirmDialog,
  RinBadge,
  RinButton,
  RinCard,
  RinColumn,
  RinDropdownMenu,
  type RinDropdownMenuItem,
  RinEmptyState,
  RinRow,
  RinSpinner,
  toast,
} from "@openrin/ui";
import { ExternalLink, FilePlus2, Languages, Pencil, RefreshCw, Trash2 } from "lucide-vue-next";
import { computed, onMounted, ref, watch } from "vue";
import { RouterLink, useRoute, useRouter } from "vue-router";
import AdminSkeleton from "../components/AdminSkeleton.vue";
import BatchTranslateDialog from "../components/BatchTranslateDialog.vue";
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
const scopedTranslateEntry = ref<AdminEntryListItemDTO | null>(null);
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
  if (!hydrateFromPeek()) {
    hasLoaded.value = false;
    items.value = [];
  }
  void loadEntries();
});

async function handleDelete(id: number) {
  await optimisticRemove(id, () => apiClient.deleteEntry(id), {
    fallbackError: t("common.error"),
  });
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
      openTranslateDialog(item);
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

function openTranslateDialog(entry: AdminEntryListItemDTO | null = null) {
  scopedTranslateEntry.value = entry;
  translateDialogOpen.value = true;
}

async function handleBatchRerender() {
  await runBatchRerender(t, { onComplete: loadEntries });
}

onMounted(() => {
  void checkStaleRenders();
});
</script>

<template>
  <RinColumn :gap="5">
    <RinRow :gap="3" align="center" justify="between" wrap>
      <RinRow :gap="2" align="center" wrap>
        <RinButton
          variant="secondary"
          size="sm"
          :disabled="renderVersionState.rerendering"
          @click="handleBatchRerender"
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
          @click="openTranslateDialog(null)"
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

    <RinCard v-if="isTranslating" variant="elevated" padding="sm">
      <RinColumn :gap="2">
        <RinRow align="center" justify="between" :gap="2" wrap>
          <RinRow align="center" :gap="2">
            <RinSpinner size="sm" />
            <span class="rin-text" data-size="xs" data-weight="medium">
              {{
                t("adminEntries.batchTranslating", {
                  done: translateDoneCount,
                  total: translateJob?.total ?? 0,
                })
              }}
            </span>
            <RinBadge :tone="translateJob?.mode === 'queue' ? 'success' : 'muted'">
              {{
                translateJob?.mode === "queue"
                  ? t("adminEntries.batchTranslateModeQueue")
                  : t("adminEntries.batchTranslateModeBrowser")
              }}
            </RinBadge>
          </RinRow>
          <RinButton
            type="button"
            variant="secondary"
            size="sm"
            :disabled="cancellingTranslate"
            @click="cancelTranslation"
          >
            {{ t("common.cancel") }}
          </RinButton>
        </RinRow>
        <div class="admin-render-progress-track">
          <div class="admin-render-progress-bar" :style="{ width: `${translatePercent}%` }" />
        </div>
        <p class="rin-text" data-size="xs" data-tone="muted">
          {{
            translateJob?.mode === "queue"
              ? t("adminEntries.batchTranslateQueueHint")
              : t("adminEntries.batchTranslateBrowserHint")
          }}
        </p>
      </RinColumn>
    </RinCard>

    <AdminSkeleton v-if="loading && !hasLoaded" variant="list" />
    <RinEmptyState
      v-else-if="items.length === 0"
      :title="entryType === 'page' ? t('adminEntries.emptyPages') : t('adminEntries.emptyPosts')"
    />
    <RinCard v-else variant="elevated" padding="none" :class="{ 'admin-list-refreshing': loading }">
      <div class="admin-divider-list">
        <div
          v-for="item in items"
          :key="item.id"
          class="admin-list-row"
          style="padding: 1rem 1.25rem; flex-wrap: wrap;"
        >
          <RinColumn :gap="1" style="min-width: 0;">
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

          <RinRow :gap="1" align="center">
            <RouterLink :to="`/entries/${item.id}`">
              <RinButton variant="ghost" size="sm" :title="t('common.edit')">
                <Pencil :size="15" />
              </RinButton>
            </RouterLink>
            <RinDropdownMenu :items="getEntryMenuItems(item)" :aria-label="t('common.moreActions')" />
          </RinRow>
        </div>
      </div>
    </RinCard>

    <BatchTranslateDialog
      v-model:open="translateDialogOpen"
      :entries="items"
      :entry-type="entryType"
      :scoped-entry="scopedTranslateEntry"
      :enabled-locales="enabledLocales"
      :default-locale="defaultLocale"
      :queue-bound="queueBound"
      @started="handleBatchTranslateStarted"
    />
  </RinColumn>
</template>
