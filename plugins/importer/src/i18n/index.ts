import { createPluginI18nRegistrar } from "@openrin/blog-core/i18n";
import type { FlattenDictionaryKeys } from "@openrin/i18n";
import { importerAdmin as enAdmin } from "./dictionaries/en.ts";
import { importerAdmin as jaAdmin } from "./dictionaries/ja.ts";
import { importerAdmin as zhCNAdmin } from "./dictionaries/zh-CN.ts";
import { importerAdmin as zhTWAdmin } from "./dictionaries/zh-TW.ts";
import { importerServerErrors as enErrors } from "./errors/en.ts";
import { importerServerErrors as jaErrors } from "./errors/ja.ts";
import { importerServerErrors as zhCNErrors } from "./errors/zh-CN.ts";
import { importerServerErrors as zhTWErrors } from "./errors/zh-TW.ts";

export type ImporterTranslationKey = FlattenDictionaryKeys<typeof enAdmin>;
export type ImporterServerErrorKey = keyof typeof enErrors;

type ImporterKeyMap = {
  readonly [K in ImporterTranslationKey]: true;
};

type ImporterErrorMap = {
  readonly [K in ImporterServerErrorKey]: true;
};

declare module "@openrin/i18n" {
  interface I18nKeyRegistry extends ImporterKeyMap {}
  interface ServerErrorKeyRegistry extends ImporterErrorMap {}
}

export const registerImporterI18n: () => void = createPluginI18nRegistrar({
  admin: { en: enAdmin, "zh-CN": zhCNAdmin, "zh-TW": zhTWAdmin, ja: jaAdmin },
  errors: { en: enErrors, "zh-CN": zhCNErrors, "zh-TW": zhTWErrors, ja: jaErrors },
});
