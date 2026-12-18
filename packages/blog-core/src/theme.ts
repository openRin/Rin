import type {
  SsrNode,
  ThemeBaseSlots,
  ThemeContentSlots,
  ThemeSiteViewModel,
} from "@openrin/theme-sdk";
import type {
  CategoryDTO,
  CategorySummaryDTO,
  CommentDTO,
  EntryDetailDTO,
  EntryStatsDTO,
  EntrySummaryDTO,
  FriendDTO,
  MomentDTO,
  TagDTO,
} from "./contracts/index.ts";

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
  stats: EntryStatsDTO;
  comments: CommentDTO[];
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
