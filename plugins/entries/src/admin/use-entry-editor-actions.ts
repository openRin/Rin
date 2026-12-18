import { toastApiError, type useAdminI18n } from "@openrin/admin-runtime";
import type { TranslateApplyPayload } from "@openrin/blog-admin";
import { LOCALE_LABELS, type SupportedLocale } from "@openrin/contracts";
import { confirmDialog, type RinDropdownMenuItem, toast } from "@openrin/ui";
import { Trash2 } from "lucide-vue-next";
import { type ComputedRef, computed, type Ref } from "vue";
import type { Router } from "vue-router";
import type { EditableTranslation } from "../server/entry-meta.ts";
import { entriesApi } from "./api.ts";
import { applyTranslatedFields } from "./entry-editor-helpers.ts";

export function useEntryEditorActions(opts: {
  t: ReturnType<typeof useAdminI18n>["t"];
  router: Router;
  entryId: ComputedRef<number | null>;
  type: Ref<"post" | "page">;
  slug: Ref<string>;
  activeLocale: Ref<SupportedLocale>;
  translations: EditableTranslation[];
  currentTranslation: ComputedRef<EditableTranslation | undefined>;
  aiGenerating: Ref<boolean>;
  translateDialogOpen: Ref<boolean>;
  addTranslation: (loc: SupportedLocale, activate?: boolean) => void;
}) {
  const {
    t,
    router,
    entryId,
    type,
    slug,
    activeLocale,
    translations,
    currentTranslation,
    aiGenerating,
    translateDialogOpen,
    addTranslation,
  } = opts;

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
    applyTranslatedFields(translations, payload, addTranslation);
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
    generateAiSummary,
    openTranslateDialog,
    applyTranslatedTarget,
    editorMoreMenuItems,
  };
}
