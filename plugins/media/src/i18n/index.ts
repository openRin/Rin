import { createPluginI18nRegistrar } from "@openrin/blog-core/i18n";
import type { FlattenDictionaryKeys } from "@openrin/i18n";
import { mediaAdmin as enAdmin } from "./dictionaries/en.ts";
import { mediaAdmin as jaAdmin } from "./dictionaries/ja.ts";
import { mediaAdmin as zhCNAdmin } from "./dictionaries/zh-CN.ts";
import { mediaAdmin as zhTWAdmin } from "./dictionaries/zh-TW.ts";
import { mediaServerErrors as enErrors } from "./errors/en.ts";
import { mediaServerErrors as jaErrors } from "./errors/ja.ts";
import { mediaServerErrors as zhCNErrors } from "./errors/zh-CN.ts";
import { mediaServerErrors as zhTWErrors } from "./errors/zh-TW.ts";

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

export const registerMediaI18n: () => void = createPluginI18nRegistrar({
  admin: { en: enAdmin, "zh-CN": zhCNAdmin, "zh-TW": zhTWAdmin, ja: jaAdmin },
  errors: { en: enErrors, "zh-CN": zhCNErrors, "zh-TW": zhTWErrors, ja: jaErrors },
});
