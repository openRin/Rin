import { createPluginI18nRegistrar } from "@openrin/blog-core/i18n";
import type { FlattenDictionaryKeys } from "@openrin/i18n";
import { commentsAdmin as enAdmin } from "./dictionaries/en/admin.ts";
import { commentsPublic as enPublic } from "./dictionaries/en/public.ts";
import { commentsAdmin as jaAdmin } from "./dictionaries/ja/admin.ts";
import { commentsPublic as jaPublic } from "./dictionaries/ja/public.ts";
import { commentsAdmin as zhCNAdmin } from "./dictionaries/zh-CN/admin.ts";
import { commentsPublic as zhCNPublic } from "./dictionaries/zh-CN/public.ts";
import { commentsAdmin as zhTWAdmin } from "./dictionaries/zh-TW/admin.ts";
import { commentsPublic as zhTWPublic } from "./dictionaries/zh-TW/public.ts";
import { commentsServerErrors as enErrors } from "./errors/en.ts";
import { commentsServerErrors as jaErrors } from "./errors/ja.ts";
import { commentsServerErrors as zhCNErrors } from "./errors/zh-CN.ts";
import { commentsServerErrors as zhTWErrors } from "./errors/zh-TW.ts";

export type CommentsTranslationKey =
  FlattenDictionaryKeys<typeof enPublic> | FlattenDictionaryKeys<typeof enAdmin>;
export type CommentsServerErrorKey = keyof typeof enErrors;

type CommentsKeyMap = {
  readonly [K in CommentsTranslationKey]: true;
};

type CommentsErrorMap = {
  readonly [K in CommentsServerErrorKey]: true;
};

declare module "@openrin/i18n" {
  interface I18nKeyRegistry extends CommentsKeyMap {}
  interface ServerErrorKeyRegistry extends CommentsErrorMap {}
}

export const registerCommentsI18n: () => void = createPluginI18nRegistrar({
  public: { en: enPublic, "zh-CN": zhCNPublic, "zh-TW": zhTWPublic, ja: jaPublic },
  admin: { en: enAdmin, "zh-CN": zhCNAdmin, "zh-TW": zhTWAdmin, ja: jaAdmin },
  errors: { en: enErrors, "zh-CN": zhCNErrors, "zh-TW": zhTWErrors, ja: jaErrors },
});
