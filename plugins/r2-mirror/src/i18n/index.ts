import { createPluginI18nRegistrar } from "@openrin/blog-core/i18n";
import type { FlattenDictionaryKeys } from "@openrin/i18n";
import { r2MirrorAdmin as enAdmin } from "./dictionaries/en.ts";
import { r2MirrorAdmin as jaAdmin } from "./dictionaries/ja.ts";
import { r2MirrorAdmin as zhCNAdmin } from "./dictionaries/zh-CN.ts";
import { r2MirrorAdmin as zhTWAdmin } from "./dictionaries/zh-TW.ts";

export type R2MirrorTranslationKey = FlattenDictionaryKeys<typeof enAdmin>;

type R2MirrorKeyMap = {
  readonly [K in R2MirrorTranslationKey]: true;
};

declare module "@openrin/i18n" {
  interface I18nKeyRegistry extends R2MirrorKeyMap {}
}

export const registerR2MirrorI18n: () => void = createPluginI18nRegistrar({
  admin: { en: enAdmin, "zh-CN": zhCNAdmin, "zh-TW": zhTWAdmin, ja: jaAdmin },
});
