import { createPluginI18nRegistrar } from "@openrin/blog-core/i18n";
import type { FlattenDictionaryKeys } from "@openrin/i18n";
import { revisionsAdmin as enAdmin } from "./dictionaries/en.ts";
import { revisionsAdmin as jaAdmin } from "./dictionaries/ja.ts";
import { revisionsAdmin as zhCNAdmin } from "./dictionaries/zh-CN.ts";
import { revisionsAdmin as zhTWAdmin } from "./dictionaries/zh-TW.ts";
import { revisionsServerErrors as enErrors } from "./errors/en.ts";
import { revisionsServerErrors as jaErrors } from "./errors/ja.ts";
import { revisionsServerErrors as zhCNErrors } from "./errors/zh-CN.ts";
import { revisionsServerErrors as zhTWErrors } from "./errors/zh-TW.ts";

export type RevisionsTranslationKey = FlattenDictionaryKeys<typeof enAdmin>;
export type RevisionsServerErrorKey = keyof typeof enErrors;

type RevisionsKeyMap = {
  readonly [K in RevisionsTranslationKey]: true;
};

type RevisionsErrorMap = {
  readonly [K in RevisionsServerErrorKey]: true;
};

declare module "@openrin/i18n" {
  interface I18nKeyRegistry extends RevisionsKeyMap {}
  interface ServerErrorKeyRegistry extends RevisionsErrorMap {}
}

export const registerRevisionsI18n: () => void = createPluginI18nRegistrar({
  admin: { en: enAdmin, "zh-CN": zhCNAdmin, "zh-TW": zhTWAdmin, ja: jaAdmin },
  errors: { en: enErrors, "zh-CN": zhCNErrors, "zh-TW": zhTWErrors, ja: jaErrors },
});
