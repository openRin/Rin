import {
  type AssertExactDictionary,
  type FlattenDictionaryKeys,
  registerTranslations,
} from "@openrin/i18n";
import { searchPublic as enPublic } from "./dictionaries/en.ts";
import { searchPublic as jaPublic } from "./dictionaries/ja.ts";
import { searchPublic as zhCNPublic } from "./dictionaries/zh-CN.ts";
import { searchPublic as zhTWPublic } from "./dictionaries/zh-TW.ts";

type _ExactZhCNPublic = AssertExactDictionary<typeof enPublic, typeof zhCNPublic>;
type _ExactZhTWPublic = AssertExactDictionary<typeof enPublic, typeof zhTWPublic>;
type _ExactJaPublic = AssertExactDictionary<typeof enPublic, typeof jaPublic>;
void (null as unknown as _ExactZhCNPublic | _ExactZhTWPublic | _ExactJaPublic);

export type SearchTranslationKey = FlattenDictionaryKeys<typeof enPublic>;

type SearchKeyMap = {
  readonly [K in SearchTranslationKey]: true;
};

declare module "@openrin/i18n" {
  interface I18nKeyRegistry extends SearchKeyMap {}
}

let registered = false;

export function registerSearchI18n(): void {
  if (registered) return;
  registered = true;
  registerTranslations("en", enPublic);
  registerTranslations("zh-CN", zhCNPublic);
  registerTranslations("zh-TW", zhTWPublic);
  registerTranslations("ja", jaPublic);
}
