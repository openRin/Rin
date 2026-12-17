import {
  compileMarkdownInBrowser,
  coreApi,
  type TranslateApplyPayload,
  toastApiError,
  useAdminI18n,
} from "@openrin/admin-sdk";
import {
  type EntryStatus,
  type EntryType,
  LOCALE_LABELS,
  SUPPORTED_LOCALES,
  type SupportedLocale,
  type UpsertTranslationInput,
} from "@openrin/contracts";
import type { CompiledMarkdownResult } from "@openrin/markdown/browser";
import { confirmDialog, type RinDropdownMenuItem, type RinSelectOption, toast } from "@openrin/ui";
import { Trash2 } from "lucide-vue-next";
import { computed, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { entriesApi } from "./api.ts";
import {
  buildExistingTranslateTargets,
  buildPublicEntryHref,
  type EditableTranslation,
  extractAllArticleImages,
  getStatusBadgeTone,
  getStatusLabelKey,
  getVisibilityBadgeTone,
  getVisibilityLabelKey,
} from "./entry-meta.ts";
import { checkStaleRenders, RENDER_VERSION } from "./render-version.ts";

export function useEntryEditor() {
  const route = useRoute();
  const router = useRouter();
  const { t } = useAdminI18n();

  const entryId = computed(() => {
    const raw = route.params.id;
    if (!raw) return null;
    const num = Number.parseInt(String(raw), 10);
    return Number.isFinite(num) ? num : null;
  });

  const enabledLocales = ref<SupportedLocale[]>([...SUPPORTED_LOCALES]);
  const defaultLocale = ref<SupportedLocale>("zh-CN");
  const activeLocale = ref<SupportedLocale>("zh-CN");

  const slug = ref("");
  const type = ref<EntryType>(route.query.type === "page" ? "page" : "post");
  const status = ref<EntryStatus>("draft");
  const pinned = ref(false);
  const listed = ref(true);
  const coverImage = ref("");
  const tagsText = ref("");

  const translations = reactive<EditableTranslation[]>([]);
  const loading = ref(true);
  const saving = ref(false);
  const aiGenerating = ref(false);
  const settingsDialogOpen = ref(false);
  const translateDialogOpen = ref(false);
  const imagePickerOpen = ref(false);
  let pendingCoverUrlHandler: ((url: string) => Promise<void>) | null = null;

  const currentTranslation = computed(() =>
    translations.find((tr) => tr.locale === activeLocale.value),
  );
  const unusedLocales = computed(() =>
    enabledLocales.value.filter((loc) => !translations.some((tr) => tr.locale === loc)),
  );
  const canTranslate = computed(() =>
    enabledLocales.value.some((loc) => loc !== activeLocale.value),
  );
  const existingTranslateTargets = computed(() => buildExistingTranslateTargets(translations));
  const articleImages = computed(() => extractAllArticleImages(translations, activeLocale.value));

  const typeOptions = computed<RinSelectOption[]>(() => [
    { value: "post", label: t("adminEditor.typePost") },
    { value: "page", label: t("adminEditor.typePage") },
  ]);
  const statusOptions = computed<RinSelectOption[]>(() => [
    { value: "draft", label: t("adminEntries.statusDraft") },
    { value: "published", label: t("adminEntries.statusPublished") },
    { value: "archived", label: t("adminEntries.statusArchived") },
  ]);
  const statusBadgeLabel = computed(() => t(getStatusLabelKey(status.value)));
  const statusBadgeTone = computed(() => getStatusBadgeTone(status.value));
  const visibilityBadgeLabel = computed(() => t(getVisibilityLabelKey(status.value, listed.value)));
  const visibilityBadgeTone = computed(() => getVisibilityBadgeTone(status.value, listed.value));
  const publicEntryHref = computed(() =>
    buildPublicEntryHref({
      entryId: entryId.value,
      status: status.value,
      slug: slug.value,
      type: type.value,
      activeLocale: activeLocale.value,
      defaultLocale: defaultLocale.value,
    }),
  );

  async function loadEntry() {
    loading.value = true;
    translations.splice(0, translations.length);
    try {
      const bootstrap = await coreApi.getSiteBootstrap();
      enabledLocales.value = bootstrap.site.i18n.enabledLocales;
      defaultLocale.value = bootstrap.site.i18n.defaultLocale;

      if (entryId.value) {
        const detail = await entriesApi.getAdminEntry(entryId.value);
        slug.value = detail.slug;
        type.value = detail.type;
        status.value = detail.status;
        pinned.value = detail.pinned;
        listed.value = detail.listed;
        coverImage.value = detail.coverImage ?? "";
        tagsText.value = detail.tagSlugs.join(", ");

        for (const tr of detail.translations) {
          translations.push({
            locale: tr.locale,
            title: tr.title,
            summary: tr.summary,
            aiSummary: tr.aiSummary ?? "",
            contentMd: tr.contentMd,
            initialContentMd: tr.contentMd,
            cachedRenderVersion: tr.renderVersion,
            cachedRenderMode: tr.renderMode,
            compiled: null,
          });
        }
        if (translations[0]) activeLocale.value = translations[0].locale;
      } else {
        slug.value = "";
        type.value = route.query.type === "page" ? "page" : "post";
        status.value = "draft";
        pinned.value = false;
        listed.value = true;
        coverImage.value = "";
        tagsText.value = "";
        const def = bootstrap.site.i18n.defaultLocale;
        activeLocale.value = def;
        translations.push({
          locale: def,
          title: "",
          summary: "",
          aiSummary: "",
          contentMd: "",
          initialContentMd: "",
          cachedRenderVersion: RENDER_VERSION,
          cachedRenderMode: "browser-full",
          compiled: null,
        });
      }
    } catch (err) {
      toastApiError(err, t("adminEditor.loadFailed"));
    } finally {
      loading.value = false;
    }
  }

  onMounted(() => {
    void loadEntry();
  });

  watch(entryId, (nextId, prevId) => {
    if (nextId !== prevId) void loadEntry();
  });

  function addTranslation(loc: SupportedLocale, activate = true) {
    if (!translations.some((tr) => tr.locale === loc)) {
      translations.push({
        locale: loc,
        title: "",
        summary: "",
        aiSummary: "",
        contentMd: "",
        initialContentMd: "",
        cachedRenderVersion: RENDER_VERSION,
        cachedRenderMode: "browser-full",
        compiled: null,
      });
    }
    if (activate) activeLocale.value = loc;
  }

  function reorderTranslations(fromLoc: SupportedLocale, targetLoc: SupportedLocale) {
    const fromIdx = translations.findIndex((tr) => tr.locale === fromLoc);
    const toIdx = translations.findIndex((tr) => tr.locale === targetLoc);
    if (fromIdx < 0 || toIdx < 0) return;
    const [moved] = translations.splice(fromIdx, 1);
    if (moved) translations.splice(toIdx, 0, moved);
  }

  function handleCompiled(result: CompiledMarkdownResult) {
    if (currentTranslation.value) currentTranslation.value.compiled = result;
  }

  async function handleSave(targetStatus?: EntryStatus) {
    if (saving.value) return;
    if (targetStatus) status.value = targetStatus;
    saving.value = true;
    try {
      const compiledTranslations: UpsertTranslationInput[] = [];
      for (const tr of translations) {
        const canReuseStoredRender = Boolean(
          entryId.value &&
            tr.compiled === null &&
            tr.initialContentMd !== undefined &&
            tr.contentMd === tr.initialContentMd &&
            tr.cachedRenderVersion >= RENDER_VERSION &&
            tr.cachedRenderMode === "browser-full",
        );
        if (canReuseStoredRender) {
          compiledTranslations.push({
            locale: tr.locale,
            title: tr.title || slug.value,
            summary: tr.summary,
            aiSummary: tr.aiSummary.trim() || null,
            contentMd: tr.contentMd,
          });
          continue;
        }
        const compiled = tr.compiled ?? (await compileMarkdownInBrowser(tr.contentMd));
        compiledTranslations.push({
          locale: tr.locale,
          title: tr.title || slug.value,
          summary: tr.summary,
          aiSummary: tr.aiSummary.trim() || null,
          contentMd: tr.contentMd,
          renderedHtml: compiled.renderedHtml,
          toc: compiled.toc,
          features: compiled.features,
          renderVersion: compiled.renderVersion,
          renderMode: compiled.renderMode,
        });
      }

      const payload = {
        slug: slug.value.trim(),
        type: type.value,
        status: status.value,
        pinned: pinned.value,
        listed: listed.value,
        coverImage: coverImage.value.trim() || null,
        tagSlugs: tagsText.value
          .split(",")
          .map((tag) => tag.trim())
          .filter(Boolean),
        translations: compiledTranslations,
      };

      if (entryId.value) {
        const updated = await entriesApi.updateEntry(entryId.value, payload);
        slug.value = updated.slug;
        for (const tr of translations) {
          tr.initialContentMd = tr.contentMd;
          tr.cachedRenderVersion = RENDER_VERSION;
          tr.cachedRenderMode = "browser-full";
        }
        void checkStaleRenders({ force: true });
        toast.success(t("adminEditor.savedRendered"));
      } else {
        const created = await entriesApi.createEntry(payload);
        slug.value = created.slug;
        for (const tr of translations) {
          tr.initialContentMd = tr.contentMd;
          tr.cachedRenderVersion = RENDER_VERSION;
          tr.cachedRenderMode = "browser-full";
        }
        void checkStaleRenders({ force: true });
        await router.replace(`/entries/${created.id}`);
        toast.success(t("adminEditor.createdNotice"));
      }
    } catch (err) {
      toastApiError(err, t("adminEditor.saveFailed"));
    } finally {
      saving.value = false;
    }
  }

  async function generateAiSummary() {
    if (!entryId.value || !currentTranslation.value) return;
    aiGenerating.value = true;
    try {
      const res = await entriesApi.generateAiSummary(
        entryId.value,
        currentTranslation.value.locale,
        { title: currentTranslation.value.title, contentMd: currentTranslation.value.contentMd },
      );
      if (res.queued) toast.info(t("adminEditor.aiQueued"));
      else if (res.ok && res.aiSummary) {
        currentTranslation.value.aiSummary = res.aiSummary;
        toast.success(t("adminEditor.aiGenerated"));
      } else toast.error(res.reason ?? t("adminEditor.aiFailed"));
    } catch (err) {
      toastApiError(err, t("adminEditor.aiFailed"));
    } finally {
      aiGenerating.value = false;
    }
  }

  function openTranslateDialog() {
    const src = currentTranslation.value;
    if (!src) return;
    if (!src.title.trim() && !src.contentMd.trim()) {
      toast.error(t("adminEditor.translateEmpty"));
      return;
    }
    translateDialogOpen.value = true;
  }

  function applyTranslatedTarget(payload: TranslateApplyPayload) {
    addTranslation(payload.locale, false);
    const dest = translations.find((tr) => tr.locale === payload.locale);
    if (!dest) return;
    if (payload.title !== undefined) dest.title = payload.title;
    if (payload.summary !== undefined) dest.summary = payload.summary;
    if (payload.aiSummary !== undefined) dest.aiSummary = payload.aiSummary;
    dest.contentMd = payload.contentMd;
    dest.compiled = null;
  }

  function openArticleImagePicker(openUrlFn: (url?: string) => Promise<void>) {
    pendingCoverUrlHandler = openUrlFn;
    imagePickerOpen.value = true;
  }

  function handlePickedArticleImage(url: string) {
    if (pendingCoverUrlHandler) void pendingCoverUrlHandler(url);
  }

  async function confirmRemoveActiveTranslation() {
    const loc = activeLocale.value;
    const ok = await confirmDialog({
      title: t("adminConfirm.removeLocaleTitle"),
      description: t("adminConfirm.removeLocaleDesc", { locale: LOCALE_LABELS[loc] }),
      confirmLabel: t("common.delete"),
      cancelLabel: t("common.cancel"),
      tone: "danger",
    });
    if (!ok || translations.length <= 1) return;
    const idx = translations.findIndex((tr) => tr.locale === loc);
    if (idx !== -1) {
      translations.splice(idx, 1);
      activeLocale.value = translations[0]!.locale;
    }
  }

  async function confirmDeleteCurrentEntry() {
    if (!entryId.value) return;
    const title =
      currentTranslation.value?.title ||
      translations[0]?.title ||
      slug.value ||
      `#${entryId.value}`;
    const ok = await confirmDialog({
      title: t("adminConfirm.deleteEntryTitle"),
      description: t("adminConfirm.deleteEntryDesc", { title }),
      confirmLabel: t("common.delete"),
      cancelLabel: t("common.cancel"),
      tone: "danger",
    });
    if (!ok) return;
    try {
      await entriesApi.deleteEntry(entryId.value);
      await router.replace(type.value === "page" ? "/pages" : "/entries");
    } catch (err) {
      toastApiError(err, t("common.error"));
    }
  }

  const editorMoreMenuItems = computed<RinDropdownMenuItem[]>(() => {
    const menu: RinDropdownMenuItem[] = [];
    if (translations.length > 1) {
      menu.push({
        id: "remove-locale",
        label: t("adminConfirm.removeCurrentLocale", { locale: LOCALE_LABELS[activeLocale.value] }),
        icon: Trash2,
        tone: "danger",
        onSelect: () => {
          void confirmRemoveActiveTranslation();
        },
      });
    }
    if (entryId.value) {
      menu.push({
        id: "delete-entry",
        label: t("common.delete"),
        icon: Trash2,
        tone: "danger",
        separatorBefore: menu.length > 0,
        onSelect: () => {
          void confirmDeleteCurrentEntry();
        },
      });
    }
    return menu;
  });

  return {
    t,
    entryId,
    enabledLocales,
    activeLocale,
    slug,
    type,
    status,
    pinned,
    listed,
    coverImage,
    tagsText,
    translations,
    loading,
    saving,
    aiGenerating,
    settingsDialogOpen,
    translateDialogOpen,
    imagePickerOpen,
    currentTranslation,
    unusedLocales,
    canTranslate,
    existingTranslateTargets,
    articleImages,
    typeOptions,
    statusOptions,
    statusBadgeLabel,
    statusBadgeTone,
    visibilityBadgeLabel,
    visibilityBadgeTone,
    publicEntryHref,
    editorMoreMenuItems,
    addTranslation,
    reorderTranslations,
    handleCompiled,
    handleSave,
    generateAiSummary,
    openTranslateDialog,
    applyTranslatedTarget,
    openArticleImagePicker,
    handlePickedArticleImage,
  };
}
