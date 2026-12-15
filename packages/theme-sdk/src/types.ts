import type {
  EntryDetailDTO,
  EntrySummaryDTO,
  SupportedLocale,
  ThemeMetadata,
  ThemeSettingValues,
} from "@rin/contracts";
import type { TranslateFn } from "@rin/i18n";

export interface ThemeNavItem {
  label: string;
  href: string;
  active?: boolean;
}

export interface ThemeLocaleLink {
  locale: SupportedLocale;
  label: string;
  href: string;
  active: boolean;
}

export interface ThemeSiteViewModel {
  siteName: string;
  siteDescription: string;
  siteAvatar: string;
  initialized: boolean;
  embeddedAdminEnabled: boolean;
  locale: SupportedLocale;
  defaultLocale: SupportedLocale;
  enabledLocales: SupportedLocale[];
  localeLinks: ThemeLocaleLink[];
  navItems: ThemeNavItem[];
  themeSettings: ThemeSettingValues;
  t: TranslateFn;
}

export interface HomePageViewModel {
  site: ThemeSiteViewModel;
  entries: EntrySummaryDTO[];
  total: number;
  page: number;
  pageSize: number;
}

export interface EntryPageViewModel {
  site: ThemeSiteViewModel;
  entry: EntryDetailDTO;
}

export interface NotFoundPageViewModel {
  site: ThemeSiteViewModel;
  path: string;
}

// biome-ignore lint/suspicious/noExplicitAny: Astro .astro component factory signature uses AstroComponentFactory
export type ThemePageComponent<TModel> = (_props: { model: TModel }) => any;

export interface RinTheme extends ThemeMetadata {
  pages: {
    Home: ThemePageComponent<HomePageViewModel>;
    Entry: ThemePageComponent<EntryPageViewModel>;
    NotFound: ThemePageComponent<NotFoundPageViewModel>;
  };
}
