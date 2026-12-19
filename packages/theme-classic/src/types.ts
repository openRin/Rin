import type { EntryFeatures, RenderMode, SupportedLocale, TocItem } from "@openrin/contracts/lite";
import type {
  SsrNode,
  ThemeBaseSlots,
  ThemeContentSlots,
  ThemeSiteViewModel,
} from "@openrin/theme-sdk";

declare module "@openrin/i18n" {
  interface I18nKeyRegistry {
    readonly "nav.search": true;
    readonly "entry.readingTime": true;
    readonly "entry.publishedOn": true;
    readonly "entry.updatedOn": true;
    readonly "entry.pinned": true;
    readonly "entry.untranslatedNotice": true;
    readonly "entry.emptyPosts": true;
    readonly "entry.aiSummaryTitle": true;
    readonly "archive.title": true;
    readonly "archive.subtitle": true;
    readonly "archive.empty": true;
    readonly "archive.postCount": true;
    readonly "tags.title": true;
    readonly "tags.subtitle": true;
    readonly "tags.empty": true;
    readonly "tags.detailTitle": true;
    readonly "tags.emptyDetail": true;
    readonly "categories.title": true;
    readonly "categories.subtitle": true;
    readonly "categories.empty": true;
    readonly "categories.detailTitle": true;
    readonly "categories.emptyDetail": true;
    readonly "categories.subcategories": true;
    readonly "categories.allCategories": true;
    readonly "moments.title": true;
    readonly "moments.subtitle": true;
    readonly "moments.empty": true;
    readonly "friends.title": true;
    readonly "friends.subtitle": true;
    readonly "friends.empty": true;
    readonly "friends.unreachable": true;
    readonly "friends.applyTitle": true;
    readonly "search.title": true;
    readonly "search.subtitle": true;
  }
}

export interface TagDTO {
  id: number;
  slug: string;
  name: string;
  count?: number;
}

export interface CategorySummaryDTO {
  id: number;
  slug: string;
  name: string;
}

export interface CategoryDTO {
  id: number;
  slug: string;
  name: string;
  description: string;
  parentId: number | null;
  sortOrder: number;
  postCount: number;
  children?: CategoryDTO[];
}

export interface AuthorSummaryDTO {
  id: number;
  username: string;
  displayName: string;
  avatarUrl: string | null;
}

export interface EntrySummaryDTO {
  id: number;
  slug: string;
  path?: string;
  type: "post" | "page";
  status: "draft" | "published" | "archived";
  pinned: boolean;
  listed: boolean;
  coverImage: string | null;
  coverBlurhash?: string | null;
  publishedAt: string | null;
  updatedAt: string;
  author: AuthorSummaryDTO;
  tags: TagDTO[];
  category?: CategorySummaryDTO | null;
  locale: SupportedLocale;
  requestedLocale: SupportedLocale;
  isFallbackLocale: boolean;
  availableLocales: SupportedLocale[];
  title: string;
  summary: string;
  aiSummary: string | null;
  readingTimeMinutes: number;
  isProtected?: boolean;
  passwordHint?: string | null;
}

export interface EntryDetailDTO extends EntrySummaryDTO {
  contentMd: string;
  renderedHtml: string;
  toc: TocItem[];
  features: EntryFeatures;
  renderVersion: number;
  renderMode: RenderMode;
}

export interface EntryStatsDTO {
  entryId: number;
  pv: number;
  uv: number;
}

export interface CommentDTO {
  id: number;
  entryId: number;
  parentId: number | null;
  authorName: string;
  authorAvatar: string | null;
  authorWebsite: string | null;
  isRegisteredUser: boolean;
  content: string;
  status: "pending" | "approved" | "rejected";
  createdAt: string;
}

export interface MomentDTO {
  id: number;
  authorId: number;
  authorName: string;
  authorAvatar: string | null;
  contentMd: string;
  renderedHtml: string;
  media: string[];
  mediaBlurhashes?: Record<string, string>;
  createdAt: string;
  updatedAt: string;
}

export interface FriendDTO {
  id: number;
  name: string;
  description: string;
  avatarUrl: string;
  siteUrl: string;
  rssUrl: string | null;
  status: "pending" | "approved" | "rejected";
  healthStatus: string;
  lastCheckedAt: string | null;
  sortOrder: number;
  createdAt: string;
}

export interface ArchiveYearGroup {
  year: string;
  entries: EntrySummaryDTO[];
}

export interface HomePageViewModel {
  site: ThemeSiteViewModel;
  entries: EntrySummaryDTO[];
  page: number;
  pageSize: number;
  total: number;
}

export interface EntryPageViewModel {
  site: ThemeSiteViewModel;
  entry: EntryDetailDTO;
  stats?: EntryStatsDTO;
  comments?: CommentDTO[];
}

export interface ArchivePageViewModel {
  site: ThemeSiteViewModel;
  groups: ArchiveYearGroup[];
}

export interface TagsPageViewModel {
  site: ThemeSiteViewModel;
  tags: TagDTO[];
}

export interface TagDetailPageViewModel {
  site: ThemeSiteViewModel;
  tagName: string;
  tagSlug: string;
  entries: EntrySummaryDTO[];
  total?: number;
  page?: number;
  pageSize?: number;
}

export interface CategoriesPageViewModel {
  site: ThemeSiteViewModel;
  categories: CategoryDTO[];
  flatCategories?: CategoryDTO[];
}

export interface CategoryDetailPageViewModel {
  site: ThemeSiteViewModel;
  category: CategoryDTO;
  ancestors: CategorySummaryDTO[];
  children: CategoryDTO[];
  entries: EntrySummaryDTO[];
  total: number;
  page: number;
  pageSize: number;
}

export interface MomentsPageViewModel {
  site: ThemeSiteViewModel;
  moments: MomentDTO[];
  total: number;
  page?: number;
  pageSize?: number;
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

export interface EntryPageSlots extends ThemeContentSlots {
  entryMeta?: SsrNode;
}

export interface FriendsPageSlots extends ThemeBaseSlots {
  friendApply?: SsrNode;
}

export interface SearchPageSlots extends ThemeBaseSlots {
  searchIsland?: SsrNode;
}
