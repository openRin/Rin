<script setup lang="ts">
import "./moments.less";
import {
  toastApiError,
  useAdminI18n,
  useBatchSelection,
  useCachedList,
  useTopbarPublicLink,
} from "@openrin/admin-runtime";
import { AdminBatchBar, AdminBatchControls, AdminListState } from "@openrin/admin-ui";
import { adminMediaApi } from "@openrin/blog-admin";
import type { MomentDTO } from "@openrin/blog-core/contracts";
import {
  buildMediaVariantsLookup,
  LOCALE_LABELS,
  type MediaAssetDTO,
  type MediaVariantDTO,
  rewriteResponsiveImagesInHtml,
  SUPPORTED_LOCALES,
  type SupportedLocale,
} from "@openrin/contracts";
import { renderMarkdownEdgeSync } from "@openrin/markdown/browser";
import {
  confirmDialog,
  RinBadge,
  RinButton,
  RinCard,
  RinCheckbox,
  RinColumn,
  RinDropdownMenu,
  type RinDropdownMenuItem,
  RinGrid,
  RinImage,
  RinRow,
  toast,
} from "@openrin/ui";
import { Pencil, Plus, Trash2 } from "lucide-vue-next";
import { onMounted, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { momentsApi } from "./api.ts";

const router = useRouter();
const { t } = useAdminI18n();

useTopbarPublicLink(() => ({
  href: "/moments",
  label: t("adminMoments.visitPage"),
  title: t("adminMoments.visitPage"),
  icon: "external-link",
}));

const { items, loading, hasLoaded, load, optimisticRemove } = useCachedList<MomentDTO>({
  peek: () => momentsApi.peekMoments(50, 0)?.items,
  fetch: async () => (await momentsApi.listMoments(50, 0)).items,
  errorMessage: () => t("adminMoments.loadFailed"),
});

const batch = useBatchSelection(items);
const variantsByUrl = ref<Map<string, readonly MediaVariantDTO[]>>(new Map());
let mediaFetchPromise: Promise<void> | null = null;

function syncVariantsFromAssets(assets: readonly MediaAssetDTO[]) {
  variantsByUrl.value = buildMediaVariantsLookup(assets);
}

const initialMedia = adminMediaApi.peekMedia();
if (initialMedia?.items?.length) {
  syncVariantsFromAssets(initialMedia.items);
}

function ensureMediaVariantsLoaded() {
  if (mediaFetchPromise) return;
  mediaFetchPromise = adminMediaApi
    .listMedia()
    .then((res) => {
      syncVariantsFromAssets(res.items);
    })
    .catch(() => {
      mediaFetchPromise = null;
    });
}

watch(
  items,
  (list) => {
    if (list.some((m) => m.renderedHtml?.includes("<img") || m.contentMd.includes("!["))) {
      ensureMediaVariantsLoaded();
    }
  },
  { immediate: true },
);

function renderMomentHtml(m: MomentDTO): string {
  const html = m.renderedHtml?.trim()
    ? m.renderedHtml
    : renderMarkdownEdgeSync(m.contentMd).renderedHtml;
  return rewriteResponsiveImagesInHtml(html, "sm", variantsByUrl.value);
}

function handlePreviewImageError(event: Event) {
  const target = event.target;
  if (!(target instanceof HTMLImageElement)) return;
  const orig = target.dataset.rinOriginalSrc;
  if (!orig || target.dataset.rinFellBack === "1") return;
  target.dataset.rinFellBack = "1";
  target.removeAttribute("srcset");
  target.removeAttribute("sizes");
  target.src = orig;
}

onMounted(async () => {
  try {
    await load();
  } catch (err) {
    toastApiError(err, t("adminMoments.authFailed"));
    loading.value = false;
  }
});

async function remove(id: number) {
  const ok = await optimisticRemove(id, () => momentsApi.deleteMoment(id), {
    fallbackError: t("common.error"),
  });
  if (ok) batch.removeFromSelection(id);
}

async function confirmBatchDelete() {
  const ids = batch.selectedItems.value.map((item) => item.id);
  if (ids.length === 0 || batch.effectiveBusy.value) return;
  const ok = await confirmDialog({
    title: t("adminConfirm.batchDeleteMomentsTitle"),
    description: t("adminConfirm.batchDeleteMomentsDesc", { count: ids.length }),
    confirmLabel: t("adminMoments.batchDelete"),
    cancelLabel: t("common.cancel"),
    tone: "danger",
  });
  if (!ok) return;

  batch.busy.value = true;
  try {
    const res = await momentsApi.batchMoments({ ids, action: "delete" });
    const removed = new Set(res.affectedIds.length > 0 ? res.affectedIds : ids);
    items.value = items.value.filter((item) => !removed.has(item.id));
    batch.clearSelection();
    toast.success(t("adminMoments.batchDeleted", { count: res.affectedCount }));
  } catch (err) {
    toastApiError(err, t("common.error"));
  } finally {
    batch.busy.value = false;
  }
}

async function confirmRemove(m: MomentDTO) {
  const ok = await confirmDialog({
    title: t("adminConfirm.deleteMomentTitle"),
    description: t("adminConfirm.deleteMomentDesc"),
    confirmLabel: t("common.delete"),
    cancelLabel: t("common.cancel"),
    tone: "danger",
  });
  if (ok) {
    await remove(m.id);
  }
}

function getMomentMenuItems(m: MomentDTO): RinDropdownMenuItem[] {
  return [
    {
      id: "edit",
      label: t("common.edit"),
      icon: Pencil,
      onSelect: () => {
        void router.push(`/moments/${m.id}`);
      },
    },
    {
      id: "delete",
      label: t("common.delete"),
      icon: Trash2,
      tone: "danger",
      onSelect: () => {
        void confirmRemove(m);
      },
    },
  ];
}

function getMomentLocales(m: MomentDTO): SupportedLocale[] {
  return Object.keys(m.translations ?? {}).filter((loc) =>
    SUPPORTED_LOCALES.includes(loc as SupportedLocale),
  ) as SupportedLocale[];
}
</script>

<template>
  <RinColumn :gap="6" :class="{ 'admin-has-batch-bar': batch.hasSelection.value }">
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
      </RinRow>
      <RinButton size="sm" @click="void router.push('/moments/new')">
        <Plus :size="14" />
        <span>{{ t("adminMoments.newTitle") }}</span>
      </RinButton>
    </RinRow>

    <AdminListState
      :loading="loading"
      :has-loaded="hasLoaded"
      :empty="items.length === 0"
      :loading-text="t('common.loading')"
      :empty-title="t('adminMoments.empty')"
    >
      <RinCard
        v-for="m in items"
        :key="m.id"
        variant="elevated"
        padding="md"
        class="admin-selectable-item"
        :data-selecting="batch.selecting.value ? 'true' : 'false'"
        :data-selected="batch.isSelected(m.id) ? 'true' : 'false'"
        @click="batch.handleItemClick(m.id, $event)"
      >
        <RinRow :gap="4" align="start" justify="between">
          <RinRow :gap="3" align="start" style="min-width: 0; flex: 1 1 0%;">
            <RinCheckbox
              v-if="batch.selecting.value"
              class="admin-select-checkbox"
              :model-value="batch.isSelected(m.id)"
              :disabled="batch.effectiveBusy.value"
              :aria-label="t('adminBatch.selectItem', { label: `#${m.id}` })"
              @select="(checked, ev) => batch.toggleItem(m.id, checked, ev)"
            />
            <RinColumn :gap="2" style="min-width: 0; flex: 1 1 0%;">
              <RinRow :gap="2" align="center" wrap class="rin-text" data-size="xs" data-tone="muted">
                <span>{{ m.authorName }} · {{ m.createdAt.slice(0, 16).replace("T", " ") }}</span>
                <RinBadge v-for="loc in getMomentLocales(m)" :key="loc" tone="muted">
                  {{ LOCALE_LABELS[loc] }}
                </RinBadge>
              </RinRow>
              <div
                class="rin-prose admin-moment-prose"
                @error.capture="handlePreviewImageError"
                v-html="renderMomentHtml(m)"
              />
              <RinGrid v-if="m.media.length > 0" :cols="3" :gap="2">
                <RinImage
                  v-for="url in m.media"
                  :key="url"
                  :src="url"
                  alt=""
                  size="sm"
                  class="admin-moment-media-thumb"
                />
              </RinGrid>
            </RinColumn>
          </RinRow>
          <RinRow :gap="1" align="center" style="flex-shrink: 0;">
            <RinButton size="sm" variant="ghost" :title="t('common.edit')" @click="void router.push(`/moments/${m.id}`)">
              <Pencil :size="14" />
            </RinButton>
            <RinDropdownMenu :items="getMomentMenuItems(m)" :aria-label="t('common.moreActions')" />
          </RinRow>
        </RinRow>
      </RinCard>
    </AdminListState>

    <AdminBatchBar
      :open="batch.hasSelection.value"
      :selected-count="batch.selectedCount.value"
      :busy="batch.effectiveBusy.value"
      @clear="batch.clearSelection"
    >
      <template #actions>
        <RinButton
          type="button"
          variant="danger"
          size="sm"
          :disabled="batch.effectiveBusy.value"
          @click="void confirmBatchDelete()"
        >
          <Trash2 :size="14" />
          <span>{{ t("adminMoments.batchDelete") }}</span>
        </RinButton>
      </template>
    </AdminBatchBar>
  </RinColumn>
</template>
