import {
  coreApi,
  isModuleEnabled,
  sessionState,
  toastApiError,
  useAdminI18n,
} from "@openrin/admin-runtime";
import { useMultilingualDrafts } from "@openrin/blog-admin";
import {
  buildEntryPath,
  DEFAULT_POST_PERMALINK_FORMAT,
  type EntryStatus,
  type EntryType,
  getAutoCoverFromContentFromSite,
  getPostPermalinkFormatFromSite,
  type PostPermalinkFormat,
} from "@openrin/blog-core/contracts";
import { type RinSelectOption, toast } from "@openrin/ui";
import { computed, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import {
  buildExistingTranslateTargets,
  buildPublicEntryHref,
  type EditableTranslation,
  extractAllArticleImages,
  getStatusLabelKey,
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

  const {
    enabledLocales,
    defaultLocale,
    activeLocale,
    drafts: translations,
    currentDraft: currentTranslation,
    unusedLocales,
    canTranslate,
    addLocale: addTranslation,
    reorderLocales: reorderTranslations,
    replaceDrafts,
    applyBootstrapLocales,
  } = useMultilingualDrafts<EditableTranslation>({
    createEmpty: (locale) => ({ locale, title: "", summary: "", aiSummary: "", contentMd: "" }),
  });

  const slug = ref("");
  const type = ref<EntryType>("post");
  const status = ref<EntryStatus>("draft");
  const pinned = ref(false);
  const listed = ref(true);
  const allowRawHtml = ref(false);
  const isAdminUser = computed(() => sessionState.user?.role === "admin");
  const coverImage = ref("");
  const tagsText = ref("");
  const categoryId = ref<number | null>(null);
  const hasPassword = ref(false);
  const password = ref("");
  const clearPassword = ref(false);
  const passwordHint = ref("");
  const pluginMeta = ref<Record<string, unknown>>({});
  const publishedAt = ref<string | null>(null);

  const FORBIDDEN_META_KEYS = new Set(["__proto__", "constructor", "prototype"]);
  function setPluginMeta(key: string, value: unknown): void {
    if (!key || FORBIDDEN_META_KEYS.has(key)) return;
    const next: Record<string, unknown> = { ...pluginMeta.value };
    if (value === undefined) {
      delete next[key];
    } else {
      next[key] = value;
    }
    pluginMeta.value = next;
  }
  const updatedAt = ref<string | null>(null);
  const permalinkFormat = ref<PostPermalinkFormat>(DEFAULT_POST_PERMALINK_FORMAT);
  const autoCoverFromContent = ref(false);

  const loading = ref(true);
  const saving = ref(false);
  const aiGenerating = ref(false);
  const settingsDialogOpen = ref(false);
  const translateDialogOpen = ref(false);
  const imagePickerOpen = ref(false);
  let pendingCoverUrlHandler: ((url: string) => Promise<void>) | null = null;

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
  const entryPathPreview = computed(() => {
    const cleanSlug = slug.value.trim();
    if (type.value === "page") {
      return `/${cleanSlug || String(entryId.value ?? "about")}`;
    }
    return buildEntryPath(
      {
        id: entryId.value ?? undefined,
        slug: cleanSlug || String(entryId.value ?? "slug"),
        type: "post",
        publishedAt: publishedAt.value,
        updatedAt: updatedAt.value,
      },
      permalinkFormat.value,
    );
  });
  const statusBadgeLabel = computed(() => t(getStatusLabelKey(status.value)));
  const visibilityBadgeLabel = computed(() => t(getVisibilityLabelKey(status.value, listed.value)));
  const publicEntryHref = computed(() =>
    buildPublicEntryHref({
      entryId: entryId.value,
      status: status.value,
      slug: slug.value,
      type: type.value,
      publishedAt: publishedAt.value,
      updatedAt: updatedAt.value,
      permalinkFormat: permalinkFormat.value,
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
      applyBootstrapLocales(bootstrap.site.i18n);
      permalinkFormat.value = getPostPermalinkFormatFromSite(bootstrap.site);
      autoCoverFromContent.value = getAutoCoverFromContentFromSite(bootstrap.site);

      if (entryId.value) {
        const detail = await entriesApi.getAdminEntry(entryId.value);
        slug.value = detail.slug;
        type.value = detail.type;
        status.value = detail.status;
        pinned.value = detail.pinned;
        listed.value = detail.listed;
        allowRawHtml.value = Boolean(detail.allowRawHtml);
        coverImage.value = detail.coverImage ?? "";
        tagsText.value = detail.tagSlugs.join(", ");
        categoryId.value = detail.categoryId ?? null;
        hasPassword.value = Boolean(detail.hasPassword);
        password.value = "";
        clearPassword.value = false;
        passwordHint.value = detail.passwordHint ?? "";
        pluginMeta.value = detail.pluginMeta ? { ...detail.pluginMeta } : {};
        publishedAt.value = detail.publishedAt ?? null;
        updatedAt.value = detail.updatedAt ?? null;

        replaceDrafts(
          detail.translations.map((tr) => ({
            locale: tr.locale,
            title: tr.title,
            summary: tr.summary,
            aiSummary: tr.aiSummary ?? "",
            contentMd: tr.contentMd,
          })),
          preserveLocale ? previousLocale : undefined,
        );
      } else {
        slug.value = "";
        type.value = route.query.type === "page" ? "page" : "post";
        status.value = "draft";
        pinned.value = false;
        listed.value = true;
        allowRawHtml.value = false;
        coverImage.value = "";
        tagsText.value = "";
        categoryId.value = null;
        hasPassword.value = false;
        password.value = "";
        clearPassword.value = false;
        passwordHint.value = "";
        pluginMeta.value = {};
        publishedAt.value = null;
        updatedAt.value = null;
        const def = bootstrap.site.i18n.defaultLocale;
        replaceDrafts([{ locale: def, title: "", summary: "", aiSummary: "", contentMd: "" }], def);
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
        ...(isAdminUser.value ? { allowRawHtml: allowRawHtml.value } : {}),
        coverImage: coverImage.value,
        publishedAt: publishedAt.value,
        tagsText: tagsText.value,
        ...(isModuleEnabled("categories") ? { categoryId: categoryId.value } : {}),
        hasPassword: hasPassword.value,
        password: password.value,
        clearPassword: clearPassword.value,
        passwordHint: passwordHint.value,
        pluginMeta: Object.keys(pluginMeta.value).length > 0 ? pluginMeta.value : undefined,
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
        if (updated.publishedAt !== undefined) publishedAt.value = updated.publishedAt;
        if (updated.coverImage !== undefined) coverImage.value = updated.coverImage ?? "";
        applySavedPasswordState();
        toast.success(t("adminEditor.savedRendered"));
      } else {
        const created = await entriesApi.createEntry(payload);
        slug.value = created.slug;
        if (created.publishedAt !== undefined) publishedAt.value = created.publishedAt;
        if (created.coverImage !== undefined) coverImage.value = created.coverImage ?? "";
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
    type,
    status,
    pinned,
    listed,
    allowRawHtml,
    isAdminUser,
    coverImage,
    autoCoverFromContent,
    publishedAt,
    tagsText,
    categoryId,
    hasPassword,
    password,
    clearPassword,
    passwordHint,
    pluginMeta,
    setPluginMeta,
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
    entryPathPreview,
    statusBadgeLabel,
    visibilityBadgeLabel,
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
