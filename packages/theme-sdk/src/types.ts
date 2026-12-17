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
} from "@openrin/contracts/lite";
import type { TranslateFn } from "@openrin/i18n/async";
import type { SsrNode } from "./jsx-runtime.ts";

export type { SsrNode };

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
  siteFavicon?: string;
  footerHtml?: string;
  turnstileSiteKey?: string;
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
  noticeHtml?: string;
}

export interface SearchPageViewModel {
  site: ThemeSiteViewModel;
  initialQuery: string;
}

export interface NotFoundPageViewModel {
  site: ThemeSiteViewModel;
  path: string;
}

export interface ThemeRenderContext {
  origin: string;
  pathname: string;
  headAssets?: SsrNode;
  bodyEndAssets?: SsrNode;
  headExtra?: SsrNode;
  bodyEndExtra?: SsrNode;
}

export interface ThemeBaseSlots {
  headerActions?: SsrNode;
  extra?: Record<string, SsrNode>;
}

export interface EntryPageSlots extends ThemeBaseSlots {
  entryMeta?: SsrNode;
  afterContent?: SsrNode;
}

export interface FriendsPageSlots extends ThemeBaseSlots {
  friendApply?: SsrNode;
}

export interface SearchPageSlots extends ThemeBaseSlots {
  searchIsland?: SsrNode;
}

export interface ThemePageProps<TModel, TSlots = ThemeBaseSlots> {
  model: TModel;
  slots: TSlots;
  render: ThemeRenderContext;
}

export type ThemePageComponent<TModel, TSlots = ThemeBaseSlots> = (
  props: ThemePageProps<TModel, TSlots>,
) => SsrNode;

export interface RinThemeAssets {
  stylesheets?: readonly string[];
}

export interface ThemeLayoutProps {
  site: ThemeSiteViewModel;
  render: ThemeRenderContext;
  headerActions?: SsrNode;
  title?: string;
  description?: string;
  ogImage?: string;
  ogType?: "website" | "article";
  hasMath?: boolean;
  wideLayout?: boolean;
  children?: SsrNode;
}

export interface RinTheme extends ThemeMetadata {
  assets?: RinThemeAssets;
  Layout: (props: ThemeLayoutProps) => SsrNode;
  pages: {
    Home: ThemePageComponent<HomePageViewModel>;
    Entry: ThemePageComponent<EntryPageViewModel, EntryPageSlots>;
    Archive: ThemePageComponent<ArchivePageViewModel>;
    NotFound: ThemePageComponent<NotFoundPageViewModel>;
    Tags?: ThemePageComponent<TagsPageViewModel>;
    TagDetail?: ThemePageComponent<TagDetailPageViewModel>;
    Moments?: ThemePageComponent<MomentsPageViewModel>;
    Friends?: ThemePageComponent<FriendsPageViewModel, FriendsPageSlots>;
    Search?: ThemePageComponent<SearchPageViewModel, SearchPageSlots>;
    // biome-ignore lint/suspicious/noExplicitAny: generic page registry allows arbitrary theme page models
    [pageKey: string]: ThemePageComponent<any, any> | undefined;
  };
}
