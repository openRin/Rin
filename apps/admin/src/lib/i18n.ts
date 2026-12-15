import { LOCALE_LABELS, SUPPORTED_LOCALES, type SupportedLocale } from "@openrin/contracts";
import { createTranslator, normalizeLocaleTag, type TranslateFn } from "@openrin/i18n";
import type { RinLocaleMenuItem, RinSelectOption } from "@openrin/ui";
import { computed, ref } from "vue";

const STORAGE_KEY = "rin-admin-locale";

function detectInitialLocale(): SupportedLocale {
  if (typeof window !== "undefined") {
    try {
      const saved = normalizeLocaleTag(window.localStorage.getItem(STORAGE_KEY));
      if (saved) return saved;
    } catch {
      // Ignore storage access errors
    }

    const navLang = window.navigator?.language ?? "";
    const exact = normalizeLocaleTag(navLang);
    if (exact) return exact;
    const lower = navLang.toLowerCase();
    if (lower.startsWith("zh-tw") || lower.startsWith("zh-hk") || lower.includes("hant")) {
      return "zh-TW";
    }
    if (lower.startsWith("zh")) return "zh-CN";
    if (lower.startsWith("ja")) return "ja";
    if (lower.startsWith("en")) return "en";
  }
  return "zh-CN";
}

const activeLocale = ref<SupportedLocale>(detectInitialLocale());

export function getAdminLocale(): SupportedLocale {
  return activeLocale.value;
}

if (typeof document !== "undefined") {
  document.documentElement.lang = activeLocale.value;
}

export function setAdminLocale(next: SupportedLocale | string): void {
  const normalized = normalizeLocaleTag(next);
  if (!normalized) return;
  activeLocale.value = normalized;
  if (typeof document !== "undefined") {
    document.documentElement.lang = normalized;
  }
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(STORAGE_KEY, normalized);
    } catch {
      // Ignore storage write errors
    }
  }
}

export function useAdminI18n() {
  const translator = computed(() => createTranslator(activeLocale.value));
  const t: TranslateFn = (key, params) => translator.value(key, params);

  const localeMenuItems = computed<RinLocaleMenuItem[]>(() =>
    SUPPORTED_LOCALES.map((loc) => ({
      locale: loc,
      label: LOCALE_LABELS[loc],
      active: loc === activeLocale.value,
    })),
  );

  const localeSelectOptions: RinSelectOption[] = SUPPORTED_LOCALES.map((loc) => ({
    value: loc,
    label: LOCALE_LABELS[loc],
  }));

  return {
    locale: activeLocale,
    setLocale: setAdminLocale,
    t,
    localeMenuItems,
    localeSelectOptions,
  };
}
