import {
  coreApi,
  toastApiError,
  useAdminI18n,
  useBatchSelection,
  useCachedList,
  useTopbarPublicLink,
} from "@openrin/admin-runtime";
import { useAdminBatchDelete, useResponsiveMediaPreview } from "@openrin/blog-admin";
import type { MomentDTO } from "@openrin/blog-core/contracts";
import {
  resolveEffectiveTimeZone,
  SUPPORTED_LOCALES,
  type SupportedLocale,
} from "@openrin/contracts";
import { confirmDialog, type RinDropdownMenuItem } from "@openrin/ui";
import { Pencil, Trash2 } from "lucide-vue-next";
import { computed, onMounted, ref, shallowRef, watch } from "vue";
import { useRouter } from "vue-router";
import { momentsApi } from "./api.ts";

const ADMIN_MOMENTS_PAGE_SIZE = 20;

export function useMomentsPage() {
  const router = useRouter();
  const { t } = useAdminI18n();

  function readCachedTimeZone(): string {
    const cached = coreApi.peekSiteBootstrap()?.site ?? coreApi.peekAdminSettings();
    if (cached?.i18n) {
      return resolveEffectiveTimeZone(cached.i18n.timezone, cached.i18n.defaultLocale);
    }
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    } catch {
      return "UTC";
    }
  }
  const siteTimeZone = ref<string>(readCachedTimeZone());

  useTopbarPublicLink(() => ({
    href: "/moments",
    label: t("adminMoments.visitPage"),
    title: t("adminMoments.visitPage"),
    icon: "external-link",
  }));

  const total = ref(0);
  const loadingMore = ref(false);
  const { items, loading, hasLoaded, load, optimisticRemove } = useCachedList<MomentDTO>({
    peek: () => {
      const cached = momentsApi.peekMoments(ADMIN_MOMENTS_PAGE_SIZE, 0);
      if (cached) total.value = cached.total;
      return cached?.items;
    },
    fetch: async (force = false) => {
      const res = await momentsApi.listMoments(ADMIN_MOMENTS_PAGE_SIZE, 0, force);
      total.value = res.total;
      return res.items;
    },
    errorMessage: () => t("adminMoments.loadFailed"),
  });

  const hasMore = computed(() => items.value.length < total.value);
  const batch = useBatchSelection(items);

  async function loadMore() {
    if (loading.value || loadingMore.value || !hasMore.value) return;
    loadingMore.value = true;
    try {
      const res = await momentsApi.listMoments(ADMIN_MOMENTS_PAGE_SIZE, items.value.length);
      total.value = res.total;
      const existingIds = new Set(items.value.map((m) => m.id));
      const appended = res.items.filter((m) => !existingIds.has(m.id));
      if (appended.length > 0) {
        items.value = [...items.value, ...appended];
      } else {
        total.value = items.value.length;
      }
    } catch (err) {
      toastApiError(err, t("adminMoments.loadFailed"));
    } finally {
      loadingMore.value = false;
    }
  }
  const { runBatchMutation } = useAdminBatchDelete<
    MomentDTO,
    { affectedIds: number[]; affectedCount: number }
  >();
  const { ensureMediaVariantsLoaded, rewriteHtml, handlePreviewImageError } =
    useResponsiveMediaPreview("sm");

  const fallbackHtmlById = shallowRef<Map<number, { source: string; html: string }>>(new Map());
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
            next.set(m.id, {
              source: m.contentMd,
              html: renderSync(m.contentMd, { allowStyleBlocks: true }).renderedHtml,
            });
          }
        }
        fallbackHtmlById.value = next;
      })
      .catch(() => {});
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
    return rewriteHtml(html);
  }

  onMounted(() => {
    void coreApi
      .getSiteBootstrap()
      .then((res) => {
        siteTimeZone.value = resolveEffectiveTimeZone(
          res.site.i18n.timezone,
          res.site.i18n.defaultLocale,
        );
      })
      .catch(() => {});
    void load();
  });

  async function remove(id: number) {
    const ok = await optimisticRemove(id, () => momentsApi.deleteMoment(id), {
      fallbackError: t("common.error"),
    });
    if (!ok) return;
    total.value = Math.max(0, total.value - 1);
    batch.removeFromSelection(id);
  }

  async function confirmBatchDelete() {
    await runBatchMutation({
      items,
      batch,
      confirm: (selected) =>
        confirmDialog({
          title: t("adminConfirm.batchDeleteMomentsTitle"),
          description: t("adminConfirm.batchDeleteMomentsDesc", { count: selected.length }),
          confirmLabel: t("adminMoments.batchDelete"),
          cancelLabel: t("common.cancel"),
          tone: "danger",
        }),
      execute: (ids) => momentsApi.batchMoments({ ids, action: "delete" }),
      successMessage: (res) => t("adminMoments.batchDeleted", { count: res.affectedCount }),
      onAfterSuccess: (res) => {
        total.value = Math.max(0, total.value - res.affectedCount);
      },
      errorMessage: () => t("common.error"),
    });
  }

  async function confirmRemove(m: MomentDTO) {
    const ok = await confirmDialog({
      title: t("adminConfirm.deleteMomentTitle"),
      description: t("adminConfirm.deleteMomentDesc"),
      confirmLabel: t("common.delete"),
      cancelLabel: t("common.cancel"),
      tone: "danger",
    });
    if (ok) await remove(m.id);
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
    siteTimeZone,
    router,
    total,
    hasMore,
    items,
    loading,
    loadingMore,
    hasLoaded,
    load,
    batch,
    renderMomentHtml,
    handlePreviewImageError,
    loadMore,
    confirmBatchDelete,
    getMomentMenuItems,
    getMomentLocales,
  };
}
