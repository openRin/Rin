<script setup lang="ts">
import {
  type AdminEntryListItemDTO,
  type BatchTranslateEntriesResponse,
  type BatchTranslateJobStatus,
  type EntryType,
  LOCALE_LABELS,
  type SupportedLocale,
} from "@openrin/contracts";
import { RENDER_VERSION } from "@openrin/markdown/browser";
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
  toast,
} from "@openrin/ui";
import { ExternalLink, FilePlus2, Languages, Pencil, RefreshCw, Trash2 } from "lucide-vue-next";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { RouterLink, useRoute, useRouter } from "vue-router";
import BatchTranslateDialog from "../components/BatchTranslateDialog.vue";
import { ApiClientError, apiClient } from "../lib/api-client.ts";
import { useAdminI18n } from "../lib/i18n.ts";
import { compileMarkdownInBrowser } from "../lib/markdown-renderer.ts";

const route = useRoute();
const router = useRouter();
const { t } = useAdminI18n();
const entryType = computed<EntryType>(() => (route.meta.entryType === "page" ? "page" : "post"));

const items = ref<AdminEntryListItemDTO[]>([]);
const loading = ref(true);
const hasLoaded = ref(false);
const rerendering = ref(false);
const translateDialogOpen = ref(false);
const scopedTranslateEntry = ref<AdminEntryListItemDTO | null>(null);
const enabledLocales = ref<SupportedLocale[]>(["zh-CN", "en"]);
const defaultLocale = ref<SupportedLocale>("zh-CN");
const queueBound = ref(false);
const translateJob = ref<BatchTranslateJobStatus | null>(null);
let pollTimer: number | null = null;
let loadSeq = 0;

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

const cachedEntries = apiClient.peekAdminEntries(entryType.value);
if (cachedEntries) {
  items.value = cachedEntries.items;
  loading.value = false;
  hasLoaded.value = true;
}

async function loadEntries() {
  const seq = ++loadSeq;
  loading.value = true;
  try {
    const listRes = await apiClient.listAdminEntries(entryType.value);
    if (seq !== loadSeq) return;
    items.value = listRes.items;
    hasLoaded.value = true;
  } catch (err) {
    if (seq !== loadSeq) return;
    toast.error(err instanceof ApiClientError ? err.message : t("adminEntries.loadFailed"));
  } finally {
    if (seq === loadSeq) {
      loading.value = false;
    }
  }
}

onMounted(() => {
  void loadEntries();
  void loadTranslateMeta();
});
onBeforeUnmount(stopTranslatePoll);
watch(entryType, (nextType) => {
  const cached = apiClient.peekAdminEntries(nextType);
  if (cached) {
    items.value = cached.items;
    hasLoaded.value = true;
  } else {
    hasLoaded.value = false;
    items.value = [];
  }
  loadEntries();
});

async function handleDelete(id: number) {
  const idx = items.value.findIndex((item) => item.id === id);
  if (idx === -1) return;
  const removed = items.value[idx];
  if (!removed) return;
  items.value.splice(idx, 1);

  try {
    await apiClient.deleteEntry(id);
  } catch (err) {
    if (!items.value.some((item) => item.id === removed.id)) {
      items.value.splice(Math.min(idx, items.value.length), 0, removed);
    }
    toast.error(err instanceof ApiClientError ? err.message : t("common.error"));
  }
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
    queueBound.value = statusRes.queueBound;
    translateJob.value = statusRes.job;
    if (statusRes.job?.status === "running") {
      startTranslatePoll();
    }
  } catch {
    // Ignore optional status bootstrap errors
  }
}

function stopTranslatePoll() {
  if (pollTimer !== null) {
    window.clearInterval(pollTimer);
    pollTimer = null;
  }
}

function startTranslatePoll() {
  stopTranslatePoll();
  pollTimer = window.setInterval(() => {
    void pollTranslateStatus();
  }, 3000);
}

async function pollTranslateStatus() {
  try {
    const res = await apiClient.getBatchTranslateStatus();
    queueBound.value = res.queueBound;
    const prevStatus = translateJob.value?.status;
    translateJob.value = res.job;
    if (res.job && res.job.status !== "running") {
      stopTranslatePoll();
      if (prevStatus === "running") {
        await loadEntries();
        if (res.job.failed > 0) {
          toast.error(
            t("adminEntries.batchTranslateDoneWithErrors", {
              completed: res.job.completed,
              failed: res.job.failed,
            }),
          );
        } else {
          toast.success(t("adminEntries.batchTranslateDone", { completed: res.job.completed }));
        }
      }
    }
  } catch {
    stopTranslatePoll();
  }
}

function openTranslateDialog(entry: AdminEntryListItemDTO | null = null) {
  scopedTranslateEntry.value = entry;
  translateDialogOpen.value = true;
}

function handleBatchTranslateStarted(res: BatchTranslateEntriesResponse) {
  if (res.queuedTasks > 0) {
    translateJob.value = {
      id: res.jobId,
      mode: res.mode,
      status: "running",
      total: res.queuedTasks,
      completed: 0,
      failed: 0,
      skipped: 0,
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      finishedAt: null,
    };
    startTranslatePoll();
    void pollTranslateStatus();
  }
}

const isTranslating = computed(() => translateJob.value?.status === "running");
const translateDoneCount = computed(() => {
  const j = translateJob.value;
  return j ? j.completed + j.skipped + j.failed : 0;
});

async function handleBatchRerender() {
  rerendering.value = true;
  try {
    const { items: stale } = await apiClient.listStaleRenders();
    if (stale.length === 0) {
      toast.info(t("adminEntries.allUpToDate"));
      return;
    }

    let count = 0;
    for (const item of stale) {
      const compiled = await compileMarkdownInBrowser(item.contentMd);
      await apiClient.patchTranslationRender(item.entryId, item.locale, {
        renderedHtml: compiled.renderedHtml,
        toc: compiled.toc,
        features: compiled.features,
        renderVersion: RENDER_VERSION,
        renderMode: "browser-full",
      });
      count += 1;
    }

    toast.success(t("adminEntries.rerenderDone", { count }));
    await loadEntries();
  } catch (err) {
    toast.error(err instanceof ApiClientError ? err.message : t("adminEntries.rerenderFailed"));
  } finally {
    rerendering.value = false;
  }
}
</script>

<template>
  <RinColumn :gap="5">
    <RinRow :gap="3" align="center" justify="between" wrap>
      <RinRow :gap="2" align="center" wrap>
        <RinButton variant="secondary" size="sm" :disabled="rerendering" @click="handleBatchRerender">
          <RefreshCw :size="14" />
          <span>{{ rerendering ? t("adminEntries.rerendering") : t("adminEntries.rerenderStale") }}</span>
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

    <div v-if="loading && !hasLoaded" class="admin-loading">{{ t("common.loading") }}</div>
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
              <RinBadge :tone="item.status === 'published' ? 'success' : 'muted'">
                {{ statusLabel(item.status) }}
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
                :tone="tr.renderMode === 'browser-full' ? 'default' : 'warning'"
              >
                {{ LOCALE_LABELS[tr.locale] }} · {{ tr.renderMode === "browser-full" ? t("adminEntries.renderFull") : t("adminEntries.renderFallback") }}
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
