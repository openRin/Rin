import type { SsrNode, ThemeBaseSlots, ThemeSiteViewModel } from "@openrin/theme-sdk";
import type {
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

export interface EntryPageSlots extends ThemeBaseSlots {
  entryMeta?: SsrNode;
  beforeContent?: SsrNode;
  afterContent?: SsrNode;
}

export interface FriendsPageSlots extends ThemeBaseSlots {
  friendApply?: SsrNode;
}

export interface SearchPageSlots extends ThemeBaseSlots {
  searchIsland?: SsrNode;
}
