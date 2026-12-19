import { coreApi, isModuleEnabled, toastApiError, useAdminI18n } from "@openrin/admin-runtime";
import type { EntryStatus, EntryType } from "@openrin/blog-core/contracts";
import { SUPPORTED_LOCALES, type SupportedLocale } from "@openrin/contracts";
import { type RinSelectOption, toast } from "@openrin/ui";
import { computed, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import {
  buildExistingTranslateTargets,
  buildPublicEntryHref,
  type EditableTranslation,
  extractAllArticleImages,
  getStatusBadgeTone,
  getStatusLabelKey,
  getVisibilityBadgeTone,
  getVisibilityLabelKey,
} from "../server/entry-meta.ts";
import { entriesApi } from "./api.ts";
import { buildUpsertEntryPayload } from "./entry-editor-helpers.ts";
import { useEntryEditorActions } from "./use-entry-editor-actions.ts";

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
  const type = ref<EntryType>("post");
  const status = ref<EntryStatus>("draft");
  const pinned = ref(false);
  const listed = ref(true);
  const coverImage = ref("");
  const tagsText = ref("");
  const categoryId = ref<number | null>(null);
  const hasPassword = ref(false);
  const password = ref("");
  const clearPassword = ref(false);
  const passwordHint = ref("");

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

  async function loadEntry(preserveLocale = false) {
    const previousLocale = activeLocale.value;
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
        categoryId.value = detail.categoryId ?? null;
        hasPassword.value = Boolean(detail.hasPassword);
        password.value = "";
        clearPassword.value = false;
        passwordHint.value = detail.passwordHint ?? "";

        for (const tr of detail.translations) {
          translations.push({
            locale: tr.locale,
            title: tr.title,
            summary: tr.summary,
            aiSummary: tr.aiSummary ?? "",
            contentMd: tr.contentMd,
          });
        }
        if (preserveLocale && translations.some((tr) => tr.locale === previousLocale)) {
          activeLocale.value = previousLocale;
        } else if (translations[0]) {
          activeLocale.value = translations[0].locale;
        }
      } else {
        slug.value = "";
        type.value = "post";
        status.value = "draft";
        pinned.value = false;
        listed.value = true;
        coverImage.value = "";
        tagsText.value = "";
        categoryId.value = null;
        hasPassword.value = false;
        password.value = "";
        clearPassword.value = false;
        passwordHint.value = "";
        const def = bootstrap.site.i18n.defaultLocale;
        activeLocale.value = def;
        translations.push({
          locale: def,
          title: "",
          summary: "",
          aiSummary: "",
          contentMd: "",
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

  async function handleSave(targetStatus?: EntryStatus) {
    if (saving.value) return;
    if (targetStatus) status.value = targetStatus;
    saving.value = true;
    try {
      const payload = buildUpsertEntryPayload({
        slug: slug.value,
        type: type.value,
        status: status.value,
        pinned: pinned.value,
        listed: listed.value,
        coverImage: coverImage.value,
        tagsText: tagsText.value,
        ...(isModuleEnabled("categories") ? { categoryId: categoryId.value } : {}),
        hasPassword: hasPassword.value,
        password: password.value,
        clearPassword: clearPassword.value,
        passwordHint: passwordHint.value,
        translations,
      });

      const applySavedPasswordState = () => {
        if (clearPassword.value) {
          hasPassword.value = false;
          passwordHint.value = "";
        } else if (password.value.length > 0) {
          hasPassword.value = true;
        }
        password.value = "";
        clearPassword.value = false;
      };

      if (entryId.value) {
        const updated = await entriesApi.updateEntry(entryId.value, payload);
        slug.value = updated.slug;
        applySavedPasswordState();
        toast.success(t("adminEditor.savedRendered"));
      } else {
        const created = await entriesApi.createEntry(payload);
        slug.value = created.slug;
        applySavedPasswordState();
        await router.replace(`/entries/${created.id}`);
        toast.success(t("adminEditor.createdNotice"));
      }
    } catch (err) {
      toastApiError(err, t("adminEditor.saveFailed"));
    } finally {
      saving.value = false;
    }
  }

  function openArticleImagePicker(openUrlFn: (url?: string) => Promise<void>) {
    pendingCoverUrlHandler = openUrlFn;
    imagePickerOpen.value = true;
  }

  function handlePickedArticleImage(url: string) {
    if (pendingCoverUrlHandler) void pendingCoverUrlHandler(url);
  }

  const actions = useEntryEditorActions({
    t,
    router,
    entryId,
    slug,
    activeLocale,
    translations,
    currentTranslation,
    aiGenerating,
    translateDialogOpen,
    addTranslation,
  });

  return {
    t,
    entryId,
    enabledLocales,
    activeLocale,
    slug,
    status,
    pinned,
    listed,
    coverImage,
    tagsText,
    categoryId,
    hasPassword,
    password,
    clearPassword,
    passwordHint,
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
    statusOptions,
    statusBadgeLabel,
    statusBadgeTone,
    visibilityBadgeLabel,
    visibilityBadgeTone,
    publicEntryHref,
    addTranslation,
    reorderTranslations,
    reloadEntry: () => loadEntry(true),
    handleSave,
    openArticleImagePicker,
    handlePickedArticleImage,
    ...actions,
  };
}
