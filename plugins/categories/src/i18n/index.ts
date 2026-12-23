import { createPluginI18nRegistrar } from "@openrin/blog-core/i18n";
import type { FlattenDictionaryKeys } from "@openrin/i18n";
import { categoriesAdmin as enAdmin } from "./dictionaries/en/admin.ts";
import { categoriesPublic as enPublic } from "./dictionaries/en/public.ts";
import { categoriesAdmin as jaAdmin } from "./dictionaries/ja/admin.ts";
import { categoriesPublic as jaPublic } from "./dictionaries/ja/public.ts";
import { categoriesAdmin as zhCNAdmin } from "./dictionaries/zh-CN/admin.ts";
import { categoriesPublic as zhCNPublic } from "./dictionaries/zh-CN/public.ts";
import { categoriesAdmin as zhTWAdmin } from "./dictionaries/zh-TW/admin.ts";
import { categoriesPublic as zhTWPublic } from "./dictionaries/zh-TW/public.ts";
import { categoriesServerErrors as enErrors } from "./errors/en.ts";
import { categoriesServerErrors as jaErrors } from "./errors/ja.ts";
import { categoriesServerErrors as zhCNErrors } from "./errors/zh-CN.ts";
import { categoriesServerErrors as zhTWErrors } from "./errors/zh-TW.ts";

export type CategoriesTranslationKey =
  FlattenDictionaryKeys<typeof enPublic> | FlattenDictionaryKeys<typeof enAdmin>;
export type CategoriesServerErrorKey = keyof typeof enErrors;

type CategoriesKeyMap = {
  readonly [K in CategoriesTranslationKey]: true;
};

type CategoriesErrorMap = {
  readonly [K in CategoriesServerErrorKey]: true;
};

declare module "@openrin/i18n" {
  interface I18nKeyRegistry extends CategoriesKeyMap {}
  interface ServerErrorKeyRegistry extends CategoriesErrorMap {}
}

export const registerCategoriesI18n: () => void = createPluginI18nRegistrar({
  public: { en: enPublic, "zh-CN": zhCNPublic, "zh-TW": zhTWPublic, ja: jaPublic },
  admin: { en: enAdmin, "zh-CN": zhCNAdmin, "zh-TW": zhTWAdmin, ja: jaAdmin },
  errors: { en: enErrors, "zh-CN": zhCNErrors, "zh-TW": zhTWErrors, ja: jaErrors },
});
