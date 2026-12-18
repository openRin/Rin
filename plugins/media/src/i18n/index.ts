import {
  type AssertExactDictionary,
  type AssertExactFlatKeys,
  type FlattenDictionaryKeys,
  registerServerErrors,
  registerTranslations,
} from "@openrin/i18n";
import { mediaAdmin as enAdmin } from "./dictionaries/en.ts";
import { mediaAdmin as jaAdmin } from "./dictionaries/ja.ts";
import { mediaAdmin as zhCNAdmin } from "./dictionaries/zh-CN.ts";
import { mediaAdmin as zhTWAdmin } from "./dictionaries/zh-TW.ts";
import { mediaServerErrors as enErrors } from "./errors/en.ts";
import { mediaServerErrors as jaErrors } from "./errors/ja.ts";
import { mediaServerErrors as zhCNErrors } from "./errors/zh-CN.ts";
import { mediaServerErrors as zhTWErrors } from "./errors/zh-TW.ts";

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

export type MediaTranslationKey = FlattenDictionaryKeys<typeof enAdmin>;
export type MediaServerErrorKey = keyof typeof enErrors;

type MediaKeyMap = {
  readonly [K in MediaTranslationKey]: true;
};

type MediaErrorMap = {
  readonly [K in MediaServerErrorKey]: true;
};

declare module "@openrin/i18n" {
  interface I18nKeyRegistry extends MediaKeyMap {
    readonly "adminEditor.extractImagesTitle": true;
    readonly "adminEditor.extractImagesEmpty": true;
  }
  interface ServerErrorKeyRegistry extends MediaErrorMap {}
}

let registered = false;

export function registerMediaI18n(): void {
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
