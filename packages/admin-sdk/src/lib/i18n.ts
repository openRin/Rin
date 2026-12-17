import { LOCALE_LABELS, SUPPORTED_LOCALES, type SupportedLocale } from "@openrin/contracts";
import {
  createTranslator,
  normalizeLocaleTag,
  type TranslateFn,
  type TranslationKey,
} from "@openrin/i18n";
import type { RinLocaleMenuItem, RinSelectOption } from "@openrin/ui";
import { computed, ref } from "vue";
import { lookupAdminPluginMessage } from "./admin-kernel.ts";
import { type AdminExtKey, lookupAdminExtMessage } from "./i18n-ext.ts";

export type AdminTranslationKey = TranslationKey | AdminExtKey;
export type AdminTranslateFn = (
  key: AdminTranslationKey | (string & {}),
  params?: Record<string, string | number>,
) => string;

const STORAGE_KEY = "rin-admin-locale";

function detectInitialLocale(): SupportedLocale {
  try {
    const saved = normalizeLocaleTag(window.localStorage.getItem(STORAGE_KEY));
    if (saved) return saved;
  } catch {
    // Ignore storage access errors
  }

  const navLang = typeof window !== "undefined" ? (window.navigator?.language ?? "") : "";
  const exact = normalizeLocaleTag(navLang);
  if (exact) return exact;
  const lower = navLang.toLowerCase();
  if (lower.startsWith("zh-tw") || lower.startsWith("zh-hk") || lower.includes("hant")) {
    return "zh-TW";
  }
  if (lower.startsWith("zh")) return "zh-CN";
  if (lower.startsWith("ja")) return "ja";
  if (lower.startsWith("en")) return "en";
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
  document.documentElement.lang = normalized;
  try {
    window.localStorage.setItem(STORAGE_KEY, normalized);
  } catch {
    // Ignore storage write errors
  }
}

const sharedTranslator = computed(() => createTranslator(activeLocale.value));
const sharedLocaleMenuItems = computed<RinLocaleMenuItem[]>(() =>
  SUPPORTED_LOCALES.map((loc) => ({
    locale: loc,
    label: LOCALE_LABELS[loc],
    active: loc === activeLocale.value,
  })),
);
const sharedLocaleSelectOptions: RinSelectOption[] = SUPPORTED_LOCALES.map((loc) => ({
  value: loc,
  label: LOCALE_LABELS[loc],
}));

function formatParams(template: string, params?: Record<string, string | number>): string {
  if (!params) return template;
  return template.replace(/\{\{(\w+)\}\}|\{(\w+)\}/g, (match, doubleKey, singleKey) => {
    const k = (doubleKey ?? singleKey) as string;
    return k in params ? String(params[k]) : match;
  });
}

export function useAdminI18n() {
  const t: AdminTranslateFn = (key, params) => {
    const keyStr = String(key);
    const pluginMessage = lookupAdminPluginMessage(activeLocale.value, keyStr);
    if (pluginMessage !== undefined) {
      return formatParams(pluginMessage, params);
    }
    const extMessage = lookupAdminExtMessage(activeLocale.value, keyStr);
    if (extMessage !== undefined) {
      return formatParams(extMessage, params);
    }
    return sharedTranslator.value(key as Parameters<TranslateFn>[0], params);
  };

  return {
    locale: activeLocale,
    setLocale: setAdminLocale,
    t,
    localeMenuItems: sharedLocaleMenuItems,
    localeSelectOptions: sharedLocaleSelectOptions,
  };
}
