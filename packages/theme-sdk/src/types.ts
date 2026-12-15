import type {
  CommentDTO,
  EntryDetailDTO,
  EntryStatsDTO,
  EntrySummaryDTO,
  FriendDTO,
  ModuleStateMap,
  MomentDTO,
  SupportedLocale,
  TagDTO,
  ThemeMetadata,
  ThemeSettingValues,
} from "@rin/contracts/lite";
import type { TranslateFn } from "@rin/i18n/async";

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
  modules: ModuleStateMap;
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
  stats: EntryStatsDTO;
  comments: CommentDTO[];
}

export interface ArchivePageViewModel {
  site: ThemeSiteViewModel;
  groups: Array<{
    year: string;
    entries: EntrySummaryDTO[];
  }>;
}

export interface TagsPageViewModel {
  site: ThemeSiteViewModel;
  tags: TagDTO[];
}

export interface TagDetailPageViewModel {
  site: ThemeSiteViewModel;
  tagSlug: string;
  tagName: string;
  entries: EntrySummaryDTO[];
}

export interface MomentsPageViewModel {
  site: ThemeSiteViewModel;
  moments: MomentDTO[];
  total: number;
}

export interface FriendsPageViewModel {
  site: ThemeSiteViewModel;
  friends: FriendDTO[];
}

export interface SearchPageViewModel {
  site: ThemeSiteViewModel;
  initialQuery: string;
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
    Archive: ThemePageComponent<ArchivePageViewModel>;
    Tags: ThemePageComponent<TagsPageViewModel>;
    TagDetail: ThemePageComponent<TagDetailPageViewModel>;
    Moments: ThemePageComponent<MomentsPageViewModel>;
    Friends: ThemePageComponent<FriendsPageViewModel>;
    Search: ThemePageComponent<SearchPageViewModel>;
    NotFound: ThemePageComponent<NotFoundPageViewModel>;
  };
}
