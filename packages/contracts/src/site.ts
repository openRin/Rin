import type { ModuleStateMap } from "./features.ts";
import type { I18nSettings } from "./locales.ts";
import type { ThemeMetadata, ThemeSettingValues } from "./themes.ts";

export interface NavPageItem {
  slug: string;
  titles: Record<string, string>;
  defaultTitle: string;
}

export interface PublicSiteConfig {
  initialized: boolean;
  siteName: string;
  siteDescription: string;
  siteAvatar: string;
  siteFavicon?: string;
  footerHtml?: string;
  activeThemeId: string;
  themeSettings: ThemeSettingValues;
  i18n: I18nSettings;
  modules: ModuleStateMap;
  cacheEpoch: number;
  pageSize: number;
  turnstileSiteKey?: string;
  navPages?: NavPageItem[];
  friendsNoticeHtml?: string;
}

export interface SiteBootstrapResponse {
  site: PublicSiteConfig;
  themes: ThemeMetadata[];
}

export interface SetupStatusResponse {
  initialized: boolean;
  embeddedAdminEnabled: boolean;
}

export interface HealthBindingsStatus {
  db: boolean;
  r2: boolean;
  siteMirror: boolean;
  queue: boolean;
  images: boolean;
  rateLimiter: boolean;
  ai: boolean;
  analyticsEngine: boolean;
}

export interface HealthBindingNames {
  r2?: string | null;
  siteMirror?: string | null;
  queue?: string | null;
  images?: string | null;
  rateLimiter?: string | null;
  ai?: string | null;
  analyticsEngine?: string | null;
}

export interface HealthResponse {
  ok: boolean;
  initialized: boolean;
  version: string;
  embeddedAdminEnabled: boolean;
  bindings: HealthBindingsStatus;
  bindingNames?: HealthBindingNames;
}
