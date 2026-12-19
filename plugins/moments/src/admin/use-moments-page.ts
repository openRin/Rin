import {
  toastApiError,
  useAdminI18n,
  useBatchSelection,
  useCachedList,
  useTopbarPublicLink,
} from "@openrin/admin-runtime";
import { adminMediaApi } from "@openrin/blog-admin";
import type { MomentDTO } from "@openrin/blog-core/contracts";
import {
  buildMediaVariantsLookup,
  type MediaAssetDTO,
  type MediaVariantDTO,
  rewriteResponsiveImagesInHtml,
  SUPPORTED_LOCALES,
  type SupportedLocale,
} from "@openrin/contracts";
import { confirmDialog, type RinDropdownMenuItem, toast } from "@openrin/ui";
import { Pencil, Trash2 } from "lucide-vue-next";
import { computed, onMounted, ref, shallowRef, watch } from "vue";
import { useRouter } from "vue-router";
import { momentsApi } from "./api.ts";

export const ADMIN_MOMENTS_PAGE_SIZE = 20;

export function useMomentsPage() {
  const router = useRouter();
  const { t } = useAdminI18n();

  useTopbarPublicLink(() => ({
    href: "/moments",
    label: t("adminMoments.visitPage"),
    title: t("adminMoments.visitPage"),
    icon: "external-link",
  }));

  const page = ref(1);
  const total = ref(0);
  const totalPages = computed(() => Math.max(1, Math.ceil(total.value / ADMIN_MOMENTS_PAGE_SIZE)));

  const offsetForPage = () => (page.value - 1) * ADMIN_MOMENTS_PAGE_SIZE;

  const { items, loading, hasLoaded, hydrateFromPeek, load, optimisticRemove } =
    useCachedList<MomentDTO>({
      peek: () => {
        const cached = momentsApi.peekMoments(ADMIN_MOMENTS_PAGE_SIZE, offsetForPage());
        if (cached) total.value = cached.total;
        return cached?.items;
      },
      fetch: async () => {
        const res = await momentsApi.listMoments(ADMIN_MOMENTS_PAGE_SIZE, offsetForPage());
        total.value = res.total;
        return res.items;
      },
      errorMessage: () => t("adminMoments.loadFailed"),
    });

  const batch = useBatchSelection(items);
  const variantsByUrl = ref<Map<string, readonly MediaVariantDTO[]>>(new Map());
  const fallbackHtmlById = shallowRef<Map<number, { source: string; html: string }>>(new Map());
  let mediaFetchPromise: Promise<void> | null = null;
  let markdownCompilerPromise: Promise<
    typeof import("@openrin/markdown/browser").renderMarkdownEdgeSync
  > | null = null;

  function ensureFallbackMarkdown(list: readonly MomentDTO[]) {
    const missing = list.filter((m) => {
      if (m.renderedHtml?.trim()) return false;
      const cached = fallbackHtmlById.value.get(m.id);
      return !cached || cached.source !== m.contentMd;
    });
    if (missing.length === 0) return;
    if (!markdownCompilerPromise) {
      markdownCompilerPromise = import("@openrin/markdown/browser")
        .then((mod) => mod.renderMarkdownEdgeSync)
        .catch((err) => {
          markdownCompilerPromise = null;
          throw err;
        });
    }
    void markdownCompilerPromise
      .then((renderSync) => {
        const next = new Map<number, { source: string; html: string }>();
        for (const m of items.value) {
          if (m.renderedHtml?.trim()) continue;
          const prev = fallbackHtmlById.value.get(m.id);
          if (prev && prev.source === m.contentMd) {
            next.set(m.id, prev);
          } else {
            next.set(m.id, { source: m.contentMd, html: renderSync(m.contentMd).renderedHtml });
          }
        }
        fallbackHtmlById.value = next;
      })
      .catch(() => {});
  }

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
      ensureFallbackMarkdown(list);
    },
    { immediate: true },
  );

  function renderMomentHtml(m: MomentDTO): string {
    const cached = fallbackHtmlById.value.get(m.id);
    const html = m.renderedHtml?.trim()
      ? m.renderedHtml
      : cached?.source === m.contentMd
        ? cached.html
        : "";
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

  async function goToPage(nextPage: number) {
    const clamped = Math.max(1, Math.min(totalPages.value, Math.floor(nextPage)));
    if (clamped === page.value) return;
    page.value = clamped;
    batch.clearSelection();
    hydrateFromPeek();
    try {
      await load();
    } catch (err) {
      toastApiError(err, t("adminMoments.loadFailed"));
      loading.value = false;
    }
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
    if (!ok) return;
    batch.removeFromSelection(id);
    total.value = Math.max(0, total.value - 1);
    if (items.value.length === 0 && page.value > 1) {
      await goToPage(page.value - 1);
    }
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
      total.value = Math.max(0, total.value - res.affectedCount);
      batch.clearSelection();
      toast.success(t("adminMoments.batchDeleted", { count: res.affectedCount }));
      if (items.value.length === 0 && page.value > 1) {
        await goToPage(page.value - 1);
      } else if (total.value > items.value.length) {
        await load();
      }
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

  return {
    t,
    router,
    page,
    total,
    totalPages,
    items,
    loading,
    hasLoaded,
    batch,
    renderMomentHtml,
    handlePreviewImageError,
    goToPage,
    confirmBatchDelete,
    getMomentMenuItems,
    getMomentLocales,
  };
}
