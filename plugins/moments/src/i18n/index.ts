import { createPluginI18nRegistrar } from "@openrin/blog-core/i18n";
import type { FlattenDictionaryKeys } from "@openrin/i18n";
import { momentsAdmin as enAdmin } from "./dictionaries/en/admin.ts";
import { momentsPublic as enPublic } from "./dictionaries/en/public.ts";
import { momentsAdmin as jaAdmin } from "./dictionaries/ja/admin.ts";
import { momentsPublic as jaPublic } from "./dictionaries/ja/public.ts";
import { momentsAdmin as zhCNAdmin } from "./dictionaries/zh-CN/admin.ts";
import { momentsPublic as zhCNPublic } from "./dictionaries/zh-CN/public.ts";
import { momentsAdmin as zhTWAdmin } from "./dictionaries/zh-TW/admin.ts";
import { momentsPublic as zhTWPublic } from "./dictionaries/zh-TW/public.ts";
import { momentsServerErrors as enErrors } from "./errors/en.ts";
import { momentsServerErrors as jaErrors } from "./errors/ja.ts";
import { momentsServerErrors as zhCNErrors } from "./errors/zh-CN.ts";
import { momentsServerErrors as zhTWErrors } from "./errors/zh-TW.ts";

export type MomentsTranslationKey =
  FlattenDictionaryKeys<typeof enPublic> | FlattenDictionaryKeys<typeof enAdmin>;
export type MomentsServerErrorKey = keyof typeof enErrors;

type MomentsKeyMap = {
  readonly [K in MomentsTranslationKey]: true;
};

type MomentsErrorMap = {
  readonly [K in MomentsServerErrorKey]: true;
};

declare module "@openrin/i18n" {
  interface I18nKeyRegistry extends MomentsKeyMap {}
  interface ServerErrorKeyRegistry extends MomentsErrorMap {}
}

export const registerMomentsI18n: () => void = createPluginI18nRegistrar({
  public: { en: enPublic, "zh-CN": zhCNPublic, "zh-TW": zhTWPublic, ja: jaPublic },
  admin: { en: enAdmin, "zh-CN": zhCNAdmin, "zh-TW": zhTWAdmin, ja: jaAdmin },
  errors: { en: enErrors, "zh-CN": zhCNErrors, "zh-TW": zhTWErrors, ja: jaErrors },
});
