import { SUPPORTED_LOCALES, type SupportedLocale } from "@openrin/contracts";
import { computed, reactive, ref } from "vue";

export interface MultilingualDraftBase {
  locale: SupportedLocale;
  contentMd: string;
}

export interface UseMultilingualDraftsOptions<T extends MultilingualDraftBase> {
  createEmpty: (locale: SupportedLocale) => T;
  initialDefaultLocale?: SupportedLocale;
  initialDrafts?: T[];
}

/**
 * Shared multilingual draft state and locale tab operations for Entry and Moment editors.
 */
export function useMultilingualDrafts<T extends MultilingualDraftBase>(
  options: UseMultilingualDraftsOptions<T>,
) {
  const initialDefault = options.initialDefaultLocale ?? "zh-CN";
  const enabledLocales = ref<SupportedLocale[]>([...SUPPORTED_LOCALES]);
  const defaultLocale = ref<SupportedLocale>(initialDefault);
  const activeLocale = ref<SupportedLocale>(initialDefault);
  const drafts = reactive<T[]>(options.initialDrafts ? [...options.initialDrafts] : []) as T[];

  const currentDraft = computed(() => drafts.find((d) => d.locale === activeLocale.value));
  const unusedLocales = computed(() =>
    enabledLocales.value.filter((loc) => !drafts.some((d) => d.locale === loc)),
  );
  const canTranslate = computed(() =>
    enabledLocales.value.some((loc) => loc !== activeLocale.value),
  );

  function addLocale(loc: SupportedLocale, activate = true) {
    if (!drafts.some((d) => d.locale === loc)) {
      drafts.push(options.createEmpty(loc));
    }
    if (activate) activeLocale.value = loc;
  }

  function removeLocale(loc: SupportedLocale, keepDefault = false): boolean {
    if (drafts.length <= 1 || (keepDefault && loc === defaultLocale.value)) return false;
    const idx = drafts.findIndex((d) => d.locale === loc);
    if (idx === -1) return false;
    drafts.splice(idx, 1);
    if (drafts[0]) activeLocale.value = drafts[0].locale;
    return true;
  }

  function reorderLocales(fromLoc: SupportedLocale, targetLoc: SupportedLocale) {
    const fromIdx = drafts.findIndex((d) => d.locale === fromLoc);
    const toIdx = drafts.findIndex((d) => d.locale === targetLoc);
    if (fromIdx < 0 || toIdx < 0) return;
    const [moved] = drafts.splice(fromIdx, 1);
    if (moved) drafts.splice(toIdx, 0, moved);
  }

  function replaceDrafts(next: T[], nextActive?: SupportedLocale) {
    drafts.splice(0, drafts.length, ...next);
    if (nextActive && drafts.some((d) => d.locale === nextActive)) {
      activeLocale.value = nextActive;
    } else if (drafts[0]) {
      activeLocale.value = drafts[0].locale;
    }
  }

  function applyBootstrapLocales(i18n: {
    enabledLocales: SupportedLocale[];
    defaultLocale: SupportedLocale;
  }) {
    enabledLocales.value = i18n.enabledLocales;
    defaultLocale.value = i18n.defaultLocale;
  }

  return {
    enabledLocales,
    defaultLocale,
    activeLocale,
    drafts,
    currentDraft,
    unusedLocales,
    canTranslate,
    addLocale,
    removeLocale,
    reorderLocales,
    replaceDrafts,
    applyBootstrapLocales,
  };
}
