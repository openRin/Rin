import {
  type AssertExactDictionary,
  type AssertExactFlatKeys,
  type FlattenDictionaryKeys,
  registerServerErrors,
  registerTranslations,
} from "@openrin/i18n";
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

type _ExactZhCNPublic = AssertExactDictionary<typeof enPublic, typeof zhCNPublic>;
type _ExactZhTWPublic = AssertExactDictionary<typeof enPublic, typeof zhTWPublic>;
type _ExactJaPublic = AssertExactDictionary<typeof enPublic, typeof jaPublic>;
type _ExactZhCNAdmin = AssertExactDictionary<typeof enAdmin, typeof zhCNAdmin>;
type _ExactZhTWAdmin = AssertExactDictionary<typeof enAdmin, typeof zhTWAdmin>;
type _ExactJaAdmin = AssertExactDictionary<typeof enAdmin, typeof jaAdmin>;
type _ExactZhCNErrors = AssertExactFlatKeys<typeof enErrors, typeof zhCNErrors>;
type _ExactZhTWErrors = AssertExactFlatKeys<typeof enErrors, typeof zhTWErrors>;
type _ExactJaErrors = AssertExactFlatKeys<typeof enErrors, typeof jaErrors>;
void (null as unknown as
  | _ExactZhCNPublic
  | _ExactZhTWPublic
  | _ExactJaPublic
  | _ExactZhCNAdmin
  | _ExactZhTWAdmin
  | _ExactJaAdmin
  | _ExactZhCNErrors
  | _ExactZhTWErrors
  | _ExactJaErrors);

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

let registered = false;

export function registerCommentsI18n(): void {
  if (registered) return;
  registered = true;
  registerTranslations("en", enPublic);
  registerTranslations("zh-CN", zhCNPublic);
  registerTranslations("zh-TW", zhTWPublic);
  registerTranslations("ja", jaPublic);
  registerTranslations("en", enAdmin);
  registerTranslations("zh-CN", zhCNAdmin);
  registerTranslations("zh-TW", zhTWAdmin);
  registerTranslations("ja", jaAdmin);
  registerServerErrors("en", enErrors);
  registerServerErrors("zh-CN", zhCNErrors);
  registerServerErrors("zh-TW", zhTWErrors);
  registerServerErrors("ja", jaErrors);
}
