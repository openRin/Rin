import type { SupportedLocale } from "@openrin/contracts/lite";
import { loadPublicTranslator, type TranslateFn } from "@openrin/i18n/public";
import type {} from "./index.ts";

/**
 * Backward-compatible wrapper around `@openrin/i18n/public`'s `loadPublicTranslator`.
 * Plugin islands should use their own co-located `load<Plugin>PublicTranslator` helper.
 */
export function loadBlogPublicTranslator(locale: SupportedLocale): Promise<TranslateFn> {
  return loadPublicTranslator(locale);
}

export type { TranslateFn };
