import {
  type AssertExactDictionary,
  type AssertExactFlatKeys,
  type FlattenDictionaryKeys,
  registerServerErrors,
  registerTranslations,
} from "@openrin/i18n";
import { blogTranslations as enTranslations } from "./dictionaries/en/index.ts";
import { blogTranslations as jaTranslations } from "./dictionaries/ja/index.ts";
import { blogTranslations as zhCNTranslations } from "./dictionaries/zh-CN/index.ts";
import { blogTranslations as zhTWTranslations } from "./dictionaries/zh-TW/index.ts";
import { blogServerErrors as enErrors } from "./errors/en.ts";
import { blogServerErrors as jaErrors } from "./errors/ja.ts";
import { blogServerErrors as zhCNErrors } from "./errors/zh-CN.ts";
import { blogServerErrors as zhTWErrors } from "./errors/zh-TW.ts";

type _ExactZhCNDict = AssertExactDictionary<typeof enTranslations, typeof zhCNTranslations>;
type _ExactZhTWDict = AssertExactDictionary<typeof enTranslations, typeof zhTWTranslations>;
type _ExactJaDict = AssertExactDictionary<typeof enTranslations, typeof jaTranslations>;
type _ExactZhCNErrors = AssertExactFlatKeys<typeof enErrors, typeof zhCNErrors>;
type _ExactZhTWErrors = AssertExactFlatKeys<typeof enErrors, typeof zhTWErrors>;
type _ExactJaErrors = AssertExactFlatKeys<typeof enErrors, typeof jaErrors>;
void (null as unknown as
  | _ExactZhCNDict
  | _ExactZhTWDict
  | _ExactJaDict
  | _ExactZhCNErrors
  | _ExactZhTWErrors
  | _ExactJaErrors);

export type BlogTranslationKey = FlattenDictionaryKeys<typeof enTranslations>;
export type BlogServerErrorKey = keyof typeof enErrors;

type BlogKeyMap = {
  readonly [K in BlogTranslationKey]: true;
};

type BlogErrorMap = {
  readonly [K in BlogServerErrorKey]: true;
};

declare module "@openrin/i18n" {
  interface I18nKeyRegistry extends BlogKeyMap {}
  interface ServerErrorKeyRegistry extends BlogErrorMap {}
}

let registered = false;

export function registerBlogI18n(): void {
  if (registered) return;
  registered = true;

  registerTranslations("en", enTranslations);
  registerTranslations("zh-CN", zhCNTranslations);
  registerTranslations("zh-TW", zhTWTranslations);
  registerTranslations("ja", jaTranslations);

  registerServerErrors("en", enErrors);
  registerServerErrors("zh-CN", zhCNErrors);
  registerServerErrors("zh-TW", zhTWErrors);
  registerServerErrors("ja", jaErrors);
}
