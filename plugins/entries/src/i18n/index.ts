import { createPluginI18nRegistrar } from "@openrin/blog-core/i18n";
import type { FlattenDictionaryKeys } from "@openrin/i18n";
import { entriesAdmin as enAdmin } from "./dictionaries/en/admin.ts";
import { entriesPublic as enPublic } from "./dictionaries/en/public.ts";
import { entriesAdmin as jaAdmin } from "./dictionaries/ja/admin.ts";
import { entriesPublic as jaPublic } from "./dictionaries/ja/public.ts";
import { entriesAdmin as zhCNAdmin } from "./dictionaries/zh-CN/admin.ts";
import { entriesPublic as zhCNPublic } from "./dictionaries/zh-CN/public.ts";
import { entriesAdmin as zhTWAdmin } from "./dictionaries/zh-TW/admin.ts";
import { entriesPublic as zhTWPublic } from "./dictionaries/zh-TW/public.ts";
import { entriesServerErrors as enErrors } from "./errors/en.ts";
import { entriesServerErrors as jaErrors } from "./errors/ja.ts";
import { entriesServerErrors as zhCNErrors } from "./errors/zh-CN.ts";
import { entriesServerErrors as zhTWErrors } from "./errors/zh-TW.ts";

export type EntriesTranslationKey =
  FlattenDictionaryKeys<typeof enPublic> | FlattenDictionaryKeys<typeof enAdmin>;
export type EntriesServerErrorKey = keyof typeof enErrors;

type EntriesKeyMap = {
  readonly [K in EntriesTranslationKey]: true;
};

type EntriesErrorMap = {
  readonly [K in EntriesServerErrorKey]: true;
};

declare module "@openrin/i18n" {
  interface I18nKeyRegistry extends EntriesKeyMap {}
  interface ServerErrorKeyRegistry extends EntriesErrorMap {}
}

export const registerEntriesI18n: () => void = createPluginI18nRegistrar({
  public: { en: enPublic, "zh-CN": zhCNPublic, "zh-TW": zhTWPublic, ja: jaPublic },
  admin: { en: enAdmin, "zh-CN": zhCNAdmin, "zh-TW": zhTWAdmin, ja: jaAdmin },
  errors: { en: enErrors, "zh-CN": zhCNErrors, "zh-TW": zhTWErrors, ja: jaErrors },
});
