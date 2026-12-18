import {
  type AssertExactDictionary,
  type FlattenDictionaryKeys,
  registerTranslations,
} from "@openrin/i18n";
import { tagsPublic as enPublic } from "./dictionaries/en.ts";
import { tagsPublic as jaPublic } from "./dictionaries/ja.ts";
import { tagsPublic as zhCNPublic } from "./dictionaries/zh-CN.ts";
import { tagsPublic as zhTWPublic } from "./dictionaries/zh-TW.ts";

type _ExactZhCNPublic = AssertExactDictionary<typeof enPublic, typeof zhCNPublic>;
type _ExactZhTWPublic = AssertExactDictionary<typeof enPublic, typeof zhTWPublic>;
type _ExactJaPublic = AssertExactDictionary<typeof enPublic, typeof jaPublic>;
void (null as unknown as _ExactZhCNPublic | _ExactZhTWPublic | _ExactJaPublic);

export type TagsTranslationKey = FlattenDictionaryKeys<typeof enPublic>;

type TagsKeyMap = {
  readonly [K in TagsTranslationKey]: true;
};

declare module "@openrin/i18n" {
  interface I18nKeyRegistry extends TagsKeyMap {}
}

let registered = false;

export function registerTagsI18n(): void {
  if (registered) return;
  registered = true;
  registerTranslations("en", enPublic);
  registerTranslations("zh-CN", zhCNPublic);
  registerTranslations("zh-TW", zhTWPublic);
  registerTranslations("ja", jaPublic);
}
