import { createPluginI18nRegistrar } from "@openrin/blog-core/i18n";
import type { FlattenDictionaryKeys } from "@openrin/i18n";
import { searchPublic as enPublic } from "./dictionaries/en.ts";
import { searchPublic as jaPublic } from "./dictionaries/ja.ts";
import { searchPublic as zhCNPublic } from "./dictionaries/zh-CN.ts";
import { searchPublic as zhTWPublic } from "./dictionaries/zh-TW.ts";

export type SearchTranslationKey = FlattenDictionaryKeys<typeof enPublic>;

type SearchKeyMap = {
  readonly [K in SearchTranslationKey]: true;
};

declare module "@openrin/i18n" {
  interface I18nKeyRegistry extends SearchKeyMap {}
}

export const registerSearchI18n: () => void = createPluginI18nRegistrar({
  public: { en: enPublic, "zh-CN": zhCNPublic, "zh-TW": zhTWPublic, ja: jaPublic },
});
