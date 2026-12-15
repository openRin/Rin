import { SUPPORTED_LOCALES } from "./locale-constants.ts";
import * as v from "./validate.ts";

export {
  type I18nSettings,
  LOCALE_LABELS,
  LOCALE_URL_SEGMENTS,
  SUPPORTED_LOCALES,
  type SupportedLocale,
} from "./locale-constants.ts";

export const SupportedLocaleSchema = v.picklist(SUPPORTED_LOCALES);

export const I18nSettingsSchema = v.object({
  defaultLocale: SupportedLocaleSchema,
  enabledLocales: v.pipe(v.array(SupportedLocaleSchema), v.minLength(1)),
  showUntranslatedInList: v.boolean(),
});
