import { coreApi, toastApiError, useAdminI18n } from "@openrin/admin-runtime";
import {
  type ExistingTargetContent,
  type TranslateApplyPayload,
  useMultilingualDrafts,
} from "@openrin/blog-admin";
import type { MomentDTO } from "@openrin/blog-core/contracts";
import { LOCALE_LABELS, SUPPORTED_LOCALES, type SupportedLocale } from "@openrin/contracts";
import { confirmDialog, type RinDropdownMenuItem, toast } from "@openrin/ui";
import { Trash2 } from "lucide-vue-next";
import { computed, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { momentsApi } from "./api.ts";

export interface MomentLocaleDraft {
  locale: SupportedLocale;
  contentMd: string;
}

export function useMomentEditor() {
  const route = useRoute();
  const router = useRouter();
  const { t } = useAdminI18n();

  const momentId = computed(() => {
    const raw = route.params.id;
    if (!raw) return null;
    const num = Number.parseInt(String(raw), 10);
    return Number.isFinite(num) ? num : null;
  });

  const loading = ref(true);
  const saving = ref(false);
  const translateDialogOpen = ref(false);

  const {
    defaultLocale,
    enabledLocales,
    activeLocale,
    drafts,
    currentDraft,
    unusedLocales,
    canTranslate,
    addLocale: addDraftLocale,
    removeLocale,
    replaceDrafts,
    applyBootstrapLocales,
  } = useMultilingualDrafts<MomentLocaleDraft>({
    createEmpty: (locale) => ({ locale, contentMd: "" }),
    initialDrafts: [{ locale: "zh-CN", contentMd: "" }],
  });
  const existingMedia = ref<string[]>([]);

  const existingTranslateTargets = computed<
    Partial<Record<SupportedLocale, ExistingTargetContent>>
  >(() => {
    const map: Partial<Record<SupportedLocale, ExistingTargetContent>> = {};
    for (const draft of drafts) {
      map[draft.locale] = { contentMd: draft.contentMd };
    }
    return map;
  });

  function populateFromMoment(m: MomentDTO) {
    existingMedia.value = [...m.media];
    const defaultContent = m.translations?.[defaultLocale.value]?.contentMd ?? m.contentMd;
    const nextDrafts: MomentLocaleDraft[] = [
      { locale: defaultLocale.value, contentMd: defaultContent },
    ];
    for (const [loc, tr] of Object.entries(m.translations ?? {})) {
      if (
        loc !== defaultLocale.value &&
        SUPPORTED_LOCALES.includes(loc as SupportedLocale) &&
        tr?.contentMd
      ) {
        nextDrafts.push({ locale: loc as SupportedLocale, contentMd: tr.contentMd });
      }
    }
    replaceDrafts(nextDrafts, defaultLocale.value);
  }

  async function loadMoment() {
    loading.value = true;
    try {
      const bootstrap = await coreApi.getSiteBootstrap();
      applyBootstrapLocales(bootstrap.site.i18n);

      if (momentId.value) {
        const cached = momentsApi.peekMoment(momentId.value);
        const moment = cached ?? (await momentsApi.getMoment(momentId.value));
        populateFromMoment(moment);
      } else {
        existingMedia.value = [];
        replaceDrafts([{ locale: defaultLocale.value, contentMd: "" }], defaultLocale.value);
      }
    } catch (err) {
      toastApiError(err, t("adminMoments.loadFailed"));
    } finally {
      loading.value = false;
    }
  }

  onMounted(() => {
    void loadMoment();
  });

  watch(momentId, (nextId, prevId) => {
    if (nextId !== prevId) void loadMoment();
  });

  function openTranslateDialog() {
    const src = currentDraft.value;
    if (!src?.contentMd.trim()) {
      toast.error(t("adminEditor.translateEmpty"));
      return;
    }
    translateDialogOpen.value = true;
  }

  function applyTranslatedMoment(payload: TranslateApplyPayload) {
    addDraftLocale(payload.locale, false);
    const dest = drafts.find((d) => d.locale === payload.locale);
    if (dest) {
      dest.contentMd = payload.contentMd;
    }
  }

  async function confirmRemoveActiveDraftLocale() {
    const loc = activeLocale.value;
    const ok = await confirmDialog({
      title: t("adminConfirm.removeLocaleTitle"),
      description: t("adminConfirm.removeLocaleDesc", { locale: LOCALE_LABELS[loc] }),
      confirmLabel: t("common.delete"),
      cancelLabel: t("common.cancel"),
      tone: "danger",
    });
    if (ok) {
      removeLocale(loc, true);
    }
  }

  const moreMenuItems = computed<RinDropdownMenuItem[]>(() => {
    if (drafts.length <= 1 || activeLocale.value === defaultLocale.value) {
      return [];
    }
    return [
      {
        id: "remove-locale",
        label: t("adminConfirm.removeCurrentLocale", { locale: LOCALE_LABELS[activeLocale.value] }),
        icon: Trash2,
        tone: "danger",
        onSelect: () => {
          void confirmRemoveActiveDraftLocale();
        },
      },
    ];
  });

  async function submit() {
    if (saving.value) return;
    const primaryDraft = drafts.find((d) => d.locale === defaultLocale.value) ?? drafts[0];
    const fallbackDraft = drafts.find((d) => d.contentMd.trim().length > 0);
    const primaryMd = (primaryDraft?.contentMd.trim() || fallbackDraft?.contentMd.trim()) ?? "";
    if (!primaryMd) {
      toast.error(t("adminEditor.translateEmpty"));
      return;
    }

    saving.value = true;
    try {
      const translations: Record<string, { contentMd: string }> = {};
      for (const draft of drafts) {
        const trimmed = draft.contentMd.trim();
        if (!trimmed) continue;
        translations[draft.locale] = { contentMd: trimmed };
      }

      const payload = {
        contentMd: primaryMd,
        media: existingMedia.value,
        translations,
      };

      if (momentId.value) {
        await momentsApi.updateMoment(momentId.value, payload);
      } else {
        await momentsApi.createMoment(payload);
      }
      await router.push("/moments");
    } catch (err) {
      toastApiError(err, t("adminMoments.saveFailed"));
    } finally {
      saving.value = false;
    }
  }

  return {
    t,
    router,
    momentId,
    loading,
    saving,
    translateDialogOpen,
    enabledLocales,
    activeLocale,
    drafts,
    currentDraft,
    unusedLocales,
    canTranslate,
    existingTranslateTargets,
    addDraftLocale,
    openTranslateDialog,
    applyTranslatedMoment,
    moreMenuItems,
    submit,
  };
}
