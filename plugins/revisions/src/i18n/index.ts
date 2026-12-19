import {
  type AssertExactDictionary,
  type AssertExactFlatKeys,
  type FlattenDictionaryKeys,
  registerServerErrors,
  registerTranslations,
} from "@openrin/i18n";
import { revisionsAdmin as enAdmin } from "./dictionaries/en.ts";
import { revisionsAdmin as jaAdmin } from "./dictionaries/ja.ts";
import { revisionsAdmin as zhCNAdmin } from "./dictionaries/zh-CN.ts";
import { revisionsAdmin as zhTWAdmin } from "./dictionaries/zh-TW.ts";
import { revisionsServerErrors as enErrors } from "./errors/en.ts";
import { revisionsServerErrors as jaErrors } from "./errors/ja.ts";
import { revisionsServerErrors as zhCNErrors } from "./errors/zh-CN.ts";
import { revisionsServerErrors as zhTWErrors } from "./errors/zh-TW.ts";

type _ExactZhCNAdmin = AssertExactDictionary<typeof enAdmin, typeof zhCNAdmin>;
type _ExactZhTWAdmin = AssertExactDictionary<typeof enAdmin, typeof zhTWAdmin>;
type _ExactJaAdmin = AssertExactDictionary<typeof enAdmin, typeof jaAdmin>;
type _ExactZhCNErrors = AssertExactFlatKeys<typeof enErrors, typeof zhCNErrors>;
type _ExactZhTWErrors = AssertExactFlatKeys<typeof enErrors, typeof zhTWErrors>;
type _ExactJaErrors = AssertExactFlatKeys<typeof enErrors, typeof jaErrors>;
void (null as unknown as
  | _ExactZhCNAdmin
  | _ExactZhTWAdmin
  | _ExactJaAdmin
  | _ExactZhCNErrors
  | _ExactZhTWErrors
  | _ExactJaErrors);

export type RevisionsTranslationKey = FlattenDictionaryKeys<typeof enAdmin>;
export type RevisionsServerErrorKey = keyof typeof enErrors;

type RevisionsKeyMap = {
  readonly [K in RevisionsTranslationKey]: true;
};

type RevisionsErrorMap = {
  readonly [K in RevisionsServerErrorKey]: true;
};

declare module "@openrin/i18n" {
  interface I18nKeyRegistry extends RevisionsKeyMap {}
  interface ServerErrorKeyRegistry extends RevisionsErrorMap {}
}

let registered = false;

export function registerRevisionsI18n(): void {
  if (registered) return;
  registered = true;
  registerTranslations("en", enAdmin);
  registerTranslations("zh-CN", zhCNAdmin);
  registerTranslations("zh-TW", zhTWAdmin);
  registerTranslations("ja", jaAdmin);
  registerServerErrors("en", enErrors);
  registerServerErrors("zh-CN", zhCNErrors);
  registerServerErrors("zh-TW", zhTWErrors);
  registerServerErrors("ja", jaErrors);
}
