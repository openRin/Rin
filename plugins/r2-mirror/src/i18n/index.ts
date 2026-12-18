import {
  type AssertExactDictionary,
  type FlattenDictionaryKeys,
  registerTranslations,
} from "@openrin/i18n";
import { r2MirrorAdmin as enAdmin } from "./dictionaries/en.ts";
import { r2MirrorAdmin as jaAdmin } from "./dictionaries/ja.ts";
import { r2MirrorAdmin as zhCNAdmin } from "./dictionaries/zh-CN.ts";
import { r2MirrorAdmin as zhTWAdmin } from "./dictionaries/zh-TW.ts";

type _ExactZhCNAdmin = AssertExactDictionary<typeof enAdmin, typeof zhCNAdmin>;
type _ExactZhTWAdmin = AssertExactDictionary<typeof enAdmin, typeof zhTWAdmin>;
type _ExactJaAdmin = AssertExactDictionary<typeof enAdmin, typeof jaAdmin>;
void (null as unknown as _ExactZhCNAdmin | _ExactZhTWAdmin | _ExactJaAdmin);

export type R2MirrorTranslationKey = FlattenDictionaryKeys<typeof enAdmin>;

type R2MirrorKeyMap = {
  readonly [K in R2MirrorTranslationKey]: true;
};

declare module "@openrin/i18n" {
  interface I18nKeyRegistry extends R2MirrorKeyMap {}
}

let registered = false;

export function registerR2MirrorI18n(): void {
  if (registered) return;
  registered = true;
  registerTranslations("en", enAdmin);
  registerTranslations("zh-CN", zhCNAdmin);
  registerTranslations("zh-TW", zhTWAdmin);
  registerTranslations("ja", jaAdmin);
}
