import type { SupportedLocale } from "@openrin/contracts/lite";
import {
  type AssertExactDictionary,
  type AssertExactFlatKeys,
  type DictionaryShape,
  type FlattenDictionaryKeys,
  registerServerErrors,
  registerTranslations,
  type TranslationSections,
} from "@openrin/i18n";
import { blogTranslations as enTranslations } from "./dictionaries/en.ts";
import { blogTranslations as jaTranslations } from "./dictionaries/ja.ts";
import { blogTranslations as zhCNTranslations } from "./dictionaries/zh-CN.ts";
import { blogTranslations as zhTWTranslations } from "./dictionaries/zh-TW.ts";
import { blogServerErrors as enErrors } from "./errors/en.ts";
import { blogServerErrors as jaErrors } from "./errors/ja.ts";
import { blogServerErrors as zhCNErrors } from "./errors/zh-CN.ts";
import { blogServerErrors as zhTWErrors } from "./errors/zh-TW.ts";

type LocaleDictionary = Readonly<Record<string, Readonly<Record<string, string>>>>;
type LocaleFlatErrors = Readonly<Record<string, string>>;

type ExactDictionary<
  Base extends LocaleDictionary,
  Actual extends LocaleDictionary,
> = DictionaryShape<Base> & {
  readonly [Section in Exclude<keyof Actual, keyof Base>]: never;
} & {
  readonly [Section in keyof Base & keyof Actual]: {
    readonly [Key in Exclude<keyof Actual[Section], keyof Base[Section]>]: never;
  };
};

type ExactFlatKeys<Base extends LocaleFlatErrors, Actual extends LocaleFlatErrors> = Readonly<
  Record<keyof Base, string>
> &
  Readonly<Record<Exclude<keyof Actual, keyof Base>, never>>;

export interface PluginI18nBundle {
  readonly public?: Readonly<Record<SupportedLocale, LocaleDictionary>>;
  readonly admin?: Readonly<Record<SupportedLocale, LocaleDictionary>>;
  readonly errors?: Readonly<Record<SupportedLocale, LocaleFlatErrors>>;
}

type VerifiedDictBundle<B> = B extends {
  readonly en: infer En extends LocaleDictionary;
  readonly "zh-CN": infer ZhCN extends LocaleDictionary;
  readonly "zh-TW": infer ZhTW extends LocaleDictionary;
  readonly ja: infer Ja extends LocaleDictionary;
}
  ? {
      readonly en: En;
      readonly "zh-CN": ExactDictionary<En, ZhCN>;
      readonly "zh-TW": ExactDictionary<En, ZhTW>;
      readonly ja: ExactDictionary<En, Ja>;
    }
  : unknown;

type VerifiedErrorBundle<B> = B extends {
  readonly en: infer En extends LocaleFlatErrors;
  readonly "zh-CN": infer ZhCN extends LocaleFlatErrors;
  readonly "zh-TW": infer ZhTW extends LocaleFlatErrors;
  readonly ja: infer Ja extends LocaleFlatErrors;
}
  ? {
      readonly en: En;
      readonly "zh-CN": ExactFlatKeys<En, ZhCN>;
      readonly "zh-TW": ExactFlatKeys<En, ZhTW>;
      readonly ja: ExactFlatKeys<En, Ja>;
    }
  : unknown;

type VerifyPluginI18nBundle<T extends PluginI18nBundle> = (T extends {
  readonly public: infer P;
}
  ? { readonly public: VerifiedDictBundle<P> }
  : unknown) &
  (T extends { readonly admin: infer A } ? { readonly admin: VerifiedDictBundle<A> } : unknown) &
  (T extends { readonly errors: infer E } ? { readonly errors: VerifiedErrorBundle<E> } : unknown);

function registerDictionaryBundle(
  bundle: Readonly<Record<SupportedLocale, LocaleDictionary>> | undefined,
): void {
  if (!bundle) return;
  registerTranslations("en", bundle.en as TranslationSections);
  registerTranslations("zh-CN", bundle["zh-CN"] as TranslationSections);
  registerTranslations("zh-TW", bundle["zh-TW"] as TranslationSections);
  registerTranslations("ja", bundle.ja as TranslationSections);
}

/**
 * Create an idempotent registrar for a plugin's i18n bundles with compile-time
 * key-parity enforcement matching `AssertExactDictionary` / `AssertExactFlatKeys`.
 */
export function createPluginI18nRegistrar<const T extends PluginI18nBundle>(
  bundle: T & VerifyPluginI18nBundle<T>,
): () => void {
  let registered = false;
  return () => {
    if (registered) return;
    registered = true;
    registerDictionaryBundle(bundle.public);
    registerDictionaryBundle(bundle.admin);
    if (bundle.errors) {
      registerServerErrors("en", bundle.errors.en);
      registerServerErrors("zh-CN", bundle.errors["zh-CN"]);
      registerServerErrors("zh-TW", bundle.errors["zh-TW"]);
      registerServerErrors("ja", bundle.errors.ja);
    }
  };
}

// Re-export exact-parity helpers for callers that also assert parity explicitly.
export type { AssertExactDictionary, AssertExactFlatKeys };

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

export const registerBlogI18n: () => void = createPluginI18nRegistrar({
  admin: {
    en: enTranslations,
    "zh-CN": zhCNTranslations,
    "zh-TW": zhTWTranslations,
    ja: jaTranslations,
  },
  errors: {
    en: enErrors,
    "zh-CN": zhCNErrors,
    "zh-TW": zhTWErrors,
    ja: jaErrors,
  },
});
