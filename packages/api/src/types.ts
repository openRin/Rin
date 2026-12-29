// ============================================================================
// Shared API Types - Used by both client and server
// ============================================================================

// Common types
export interface ApiResponse<T> {
  data?: T;
  error?: {
    status: number;
    value: string;
  };
}

export interface RequestOptions {
  headers?: Record<string, string>;
}

// ============================================================================
// Feed Types
// ============================================================================

export interface Feed {
  summary?: string;
  id: number;
  title: string | null;
  content: string;
  uid: number;
  createdAt: string;
  updatedAt: string;
  ai_summary: string;
  ai_summary_status: "idle" | "pending" | "processing" | "completed" | "failed";
  ai_summary_error: string;
  hashtags: Array<{ id: number; name: string }>;
  user: {
    avatar: string | null;
    id: number;
    username: string;
  };
  pv: number;
  uv: number;
  top?: number;
}

export interface FeedListResponse {
  size: number;
  data: Array<{
    id: number;
    title: string | null;
    summary: string;
    hashtags: Array<{ id: number; name: string }>;
    user: {
      avatar: string | null;
      id: number;
      username: string;
    };
    avatar: string | null;
    createdAt: string;
    updatedAt: string;
    pv: number;
    uv: number;
  }>;
  hasNext: boolean;
}

export interface TimelineItem {
  id: number;
  title: string | null;
  createdAt: string;
}

export interface CreateFeedRequest {
  title: string;
  content: string;
  summary?: string;
  alias?: string;
  draft: boolean;
  listed: boolean;
  createdAt?: string;
  tags: string[];
}

export interface UpdateFeedRequest {
  title?: string;
  content?: string;
  summary?: string;
  alias?: string;
  listed: boolean;
  draft?: boolean;
  createdAt?: string;
  tags?: string[];
  top?: number;
}

export interface AdjacentFeed {
  id: number;
  title: string | null;
  summary: string;
  hashtags: Array<{ id: number; name: string }>;
  createdAt: string;
  updatedAt: string;
}

export interface AdjacentFeedResponse {
  previousFeed: AdjacentFeed | null;
  nextFeed: AdjacentFeed | null;
}

// ============================================================================
// User Types
// ============================================================================

export interface UserProfile {
  id: number;
  username: string;
  avatar: string | null;
  permission: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface UserAdminInfo {
  id: number;
  username: string;
  openid: string;
  avatar: string | null;
  permission: number | null;
  frozen: number;
  createdAt: string;
  updatedAt: string;
}

export interface UpdateProfileRequest {
  username?: string;
  avatar?: string | null;
}

export interface UpdateUserFreezeRequest {
  frozen: number;
}

// User status constants
export const UserStatus = {
  Normal: 0,
  Frozen: 1,
} as const;

// ============================================================================
// Card Key Types
// ============================================================================

export type CardKeyStatus = 'active' | 'frozen' | 'invalid' | 'expired';

export interface CardKeyInfo {
  id: number;
  code: string;
  status: CardKeyStatus;
  note: string;
  expiryHours: number;
  createdAt: string;
  updatedAt: string;
  createdBy: number | null;
  activatedBy: number | null;
  /** Moment the clock starts running; null while the card is still unclaimed. */
  activatedAt: string | null;
}

export interface GenerateCardKeysRequest {
  count?: number;
  prefix?: string;
  note?: string;
  expiryHours?: number;
}

export interface GenerateCardKeysResponse {
  success: boolean;
  cards: CardKeyInfo[];
}

export interface UpdateCardStatusRequest {
  status: CardKeyStatus;
}

export interface VerifyCardKeyRequest {
  code: string;
}

export interface VerifyCardKeyResponse {
  valid: boolean;
  status: CardKeyStatus | null;
  code: string | null;
  message: string;
  activatedAt: string | null;
  expiresAt: string | null;
}

export interface ActivateCardKeyRequest {
  code: string;
}

export interface ActivateCardKeyResponse {
  success: boolean;
  card?: CardKeyInfo;
  message: string;
}

// ============================================================================
// Auth Types
// ============================================================================

export interface AuthStatus {
  github: boolean;
  password: boolean;
}

export interface LoginRequest {
  username: string;
  password: string;
}

export interface LoginResponse {
  success: boolean;
  token?: string;
  user: UserProfile;
}

// ============================================================================
// Tag Types
// ============================================================================

export interface Tag {
  id: number;
  name: string;
  count: number;
  createdAt: string;
  updatedAt: string;
}

export interface TagDetail extends Tag {
  feeds: Feed[];
}

// ============================================================================
// Comment Types
// ============================================================================

export interface Comment {
  id: number;
  content: string;
  createdAt: string;
  updatedAt: string;
  /** 登录用户的评论 */
  user?: {
    id: number;
    username: string;
    avatar: string | null;
    permission: number | null;
  } | null;
  /** 游客评论的昵称 */
  guestName?: string;
  /** 游客评论的邮箱 */
  guestEmail?: string;
  /** 游客评论的网站 */
  guestWebsite?: string;
  /** 审核状态 */
  approved: boolean;
}

export interface CreateCommentRequest {
  content: string;
  /** 游客昵称（未登录时必填） */
  guestName?: string;
  /** 游客邮箱（可选） */
  guestEmail?: string;
  /** 游客网站（可选） */
  guestWebsite?: string;
}

// ============================================================================
// Friend Types
// ============================================================================

export interface Friend {
  id: number;
  name: string;
  desc: string | null;
  avatar: string;
  url: string;
  accepted: number;
  sort_order: number | null;
  createdAt: string;
  uid: number;
  updatedAt: string;
  health: string;
}

export interface FriendListResponse {
  friend_list: Friend[];
  apply_list: Friend | null;
}

export interface CreateFriendRequest {
  name: string;
  desc: string;
  avatar: string;
  url: string;
}

export interface UpdateFriendRequest {
  name: string;
  desc: string;
  avatar?: string;
  url: string;
  accepted?: number;
  sort_order?: number;
}

// ============================================================================
// Moment Types
// ============================================================================

export interface Moment {
  id: number;
  content: string;
  createdAt: string;
  updatedAt: string;
  user: {
    id: number;
    username: string;
    avatar: string;
  };
}

export interface CreateMomentRequest {
  content: string;
}

export interface MomentListResponse {
  data: Moment[];
  hasNext: boolean;
}

// ============================================================================
// Config Types
// ============================================================================

export type ConfigType = 'client' | 'server';

export interface ConfigResponse {
  [key: string]: any;
}

// ============================================================================
// AI Config Types
// ============================================================================

export interface AIConfig {
  enabled: boolean;
  provider: string;
  model: string;
  api_key: string;
  api_url: string;
}

// ============================================================================
// Storage Types
// ============================================================================

export interface UploadResponse {
  url: string;
}

// ============================================================================
// Search Types
// ============================================================================

// Uses FeedListResponse

// ============================================================================
// WordPress Import Types
// ============================================================================

export interface WordPressImportResponse {
  success: number;
  skipped: number;
  skippedList: Array<{ title: string; reason: string }>;
}

// ============================================================================
// API Endpoint Paths
// ============================================================================

export const API_PATHS = {
  // Feed
  FEED_LIST: '/api/feed',
  FEED_TIMELINE: '/api/feed/timeline',
  FEED_GET: (id: number | string) => `/api/feed/${id}`,
  FEED_CREATE: '/api/feed',
  FEED_UPDATE: (id: number) => `/api/feed/${id}`,
  FEED_DELETE: (id: number) => `/api/feed/${id}`,
  FEED_ADJACENT: (id: number | string) => `/api/feed/adjacent/${id}`,
  FEED_SET_TOP: (id: number) => `/api/feed/top/${id}`,

  // Auth
  AUTH_STATUS: '/api/auth/status',
  AUTH_LOGIN: '/api/auth/login',

  // User
  USER_PROFILE: '/api/user/profile',
  USER_UPDATE_PROFILE: '/api/user/profile',
  USER_LOGOUT: '/api/user/logout',
  USER_GITHUB: '/api/user/github',

  // Tag
  TAG_LIST: '/api/tag',
  TAG_GET: (name: string) => `/api/tag/${encodeURIComponent(name)}`,

  // Comment
  COMMENT_LIST: (feedId: number) => `/api/comment/${feedId}`,
  COMMENT_CREATE: (feedId: number) => `/api/comment/${feedId}`,
  COMMENT_DELETE: (id: number) => `/api/comment/${id}`,

  // Friend
  FRIEND_LIST: '/api/friend',
  FRIEND_CREATE: '/api/friend',
  FRIEND_UPDATE: (id: number) => `/api/friend/${id}`,
  FRIEND_DELETE: (id: number) => `/api/friend/${id}`,

  // Moments
  MOMENTS_LIST: '/api/moments',
  MOMENTS_CREATE: '/api/moments',
  MOMENTS_UPDATE: (id: number) => `/api/moments/${id}`,
  MOMENTS_DELETE: (id: number) => `/api/moments/${id}`,

  // Config
  CONFIG_GET: (type: ConfigType) => `/config/${type}`,
  CONFIG_UPDATE: (type: ConfigType) => `/config/${type}`,
  CONFIG_CLEAR_CACHE: '/config/cache',

  // AI Config (deprecated - use CONFIG_GET/CONFIG_UPDATE with 'server' type instead)
  /** @deprecated Use CONFIG_GET('server') instead. AI config is now part of server config. */
  AI_CONFIG_GET: '/ai-config',
  /** @deprecated Use CONFIG_UPDATE('server', {...}) instead. AI config is now part of server config. */
  AI_CONFIG_UPDATE: '/ai-config',

  // Storage
  STORAGE_UPLOAD: '/storage',

  // Favicon
  FAVICON_GET: '/favicon',
  FAVICON_GET_ORIGINAL: '/favicon/original',
  FAVICON_UPLOAD: '/favicon',

  // Search
  SEARCH: (keyword: string) => `/search/${encodeURIComponent(keyword)}`,

  // WordPress
  WP_IMPORT: '/wp',

  // RSS
  RSS_GET: (name: string) => `/${encodeURIComponent(name)}`,
} as const;

export type APIEndpoint = typeof API_PATHS;

// ============================================================================
// Gold Market (Workspace monitoring)
// ============================================================================

/** 实时报价（国内现货 / 国际期货） */
export interface GoldQuote {
  /** 行情代码：AU9999 / AUTD / GC */
  symbol: string;
  /** 展示名称 */
  name: string;
  /** 最新价 */
  price: number;
  /** 今开 */
  open: number;
  /** 最高 */
  high: number;
  /** 最低 */
  low: number;
  /** 昨结/昨收 */
  prevSettle: number;
  /** 相对昨结的涨跌幅（%） */
  changePct: number;
  /** 计价单位，如 元/克、美元/盎司 */
  unit: string;
  /** 行情时间 HH:mm:ss */
  time: string;
  /** 行情日期 YYYY-MM-DD */
  date: string;
}

/** 日K线单根数据 */
export interface GoldBar {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
}

/** 一条价格序列（日K收盘） */
export interface GoldSeries {
  name: string;
  unit: string;
  bars: GoldBar[];
}

/** GET /api/market/gold 响应 */
export interface GoldMarketResponse {
  /** 服务端生成时间（ISO） */
  updatedAt: string;
  quotes: GoldQuote[];
  /** 美元兑人民币（用于溢价换算），获取失败时为 null */
  fxUsdcny: number | null;
  /** 国内金价相对国际金价的参考溢价（%），计算失败时为 null */
  premiumPct: number | null;
  series: {
    /** 沪金主力连续（上海期货交易所，元/克） */
    shfe: GoldSeries | null;
    /** COMEX 黄金主力（国际定价基准，美元/盎司） */
    comex: GoldSeries | null;
  };
  /** 部分数据源失败时的警告（此时仍返回可用数据） */
  warnings: string[];
}

/** POST /api/market/gold/analysis 响应 */
export interface GoldAnalysisResponse {
  /** AI 生成的市场解读（Markdown） */
  analysis: string;
  /** 生成使用的 AI 提供商 / 模型 */
  provider: string;
  model: string;
  /** 生成时间（ISO） */
  generatedAt: string;
  /** 解读所基于的行情快照 */
  basedOn: {
    quotes: Array<{ symbol: string; name: string; price: number }>;
    fxUsdcny: number | null;
  };
}