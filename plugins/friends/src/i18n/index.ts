import { createPluginI18nRegistrar } from "@openrin/blog-core/i18n";
import type { FlattenDictionaryKeys } from "@openrin/i18n";
import { friendsAdmin as enAdmin } from "./dictionaries/en/admin.ts";
import { friendsPublic as enPublic } from "./dictionaries/en/public.ts";
import { friendsAdmin as jaAdmin } from "./dictionaries/ja/admin.ts";
import { friendsPublic as jaPublic } from "./dictionaries/ja/public.ts";
import { friendsAdmin as zhCNAdmin } from "./dictionaries/zh-CN/admin.ts";
import { friendsPublic as zhCNPublic } from "./dictionaries/zh-CN/public.ts";
import { friendsAdmin as zhTWAdmin } from "./dictionaries/zh-TW/admin.ts";
import { friendsPublic as zhTWPublic } from "./dictionaries/zh-TW/public.ts";
import { friendsServerErrors as enErrors } from "./errors/en.ts";
import { friendsServerErrors as jaErrors } from "./errors/ja.ts";
import { friendsServerErrors as zhCNErrors } from "./errors/zh-CN.ts";
import { friendsServerErrors as zhTWErrors } from "./errors/zh-TW.ts";

export type FriendsTranslationKey =
  FlattenDictionaryKeys<typeof enPublic> | FlattenDictionaryKeys<typeof enAdmin>;
export type FriendsServerErrorKey = keyof typeof enErrors;

type FriendsKeyMap = {
  readonly [K in FriendsTranslationKey]: true;
};

type FriendsErrorMap = {
  readonly [K in FriendsServerErrorKey]: true;
};

declare module "@openrin/i18n" {
  interface I18nKeyRegistry extends FriendsKeyMap {}
  interface ServerErrorKeyRegistry extends FriendsErrorMap {}
}

export const registerFriendsI18n: () => void = createPluginI18nRegistrar({
  public: { en: enPublic, "zh-CN": zhCNPublic, "zh-TW": zhTWPublic, ja: jaPublic },
  admin: { en: enAdmin, "zh-CN": zhCNAdmin, "zh-TW": zhTWAdmin, ja: jaAdmin },
  errors: { en: enErrors, "zh-CN": zhCNErrors, "zh-TW": zhTWErrors, ja: jaErrors },
});
