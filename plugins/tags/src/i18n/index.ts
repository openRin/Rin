import { createPluginI18nRegistrar } from "@openrin/blog-core/i18n";
import type { FlattenDictionaryKeys } from "@openrin/i18n";
import { tagsPublic as enPublic } from "./dictionaries/en.ts";
import { tagsPublic as jaPublic } from "./dictionaries/ja.ts";
import { tagsPublic as zhCNPublic } from "./dictionaries/zh-CN.ts";
import { tagsPublic as zhTWPublic } from "./dictionaries/zh-TW.ts";

export type TagsTranslationKey = FlattenDictionaryKeys<typeof enPublic>;

type TagsKeyMap = {
  readonly [K in TagsTranslationKey]: true;
};

declare module "@openrin/i18n" {
  interface I18nKeyRegistry extends TagsKeyMap {}
}

export const registerTagsI18n: () => void = createPluginI18nRegistrar({
  public: { en: enPublic, "zh-CN": zhCNPublic, "zh-TW": zhTWPublic, ja: jaPublic },
});
