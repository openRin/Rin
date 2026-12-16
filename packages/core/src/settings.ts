import {
  type FeatureId,
  type I18nSettings,
  type PublicSiteConfig,
  SUPPORTED_LOCALES,
  type SupportedLocale,
  type ThemeSettingValues,
} from "@openrin/contracts/lite";
import { resolveModuleStates } from "./features.ts";

export const SETTING_KEYS = {
  SITE_INITIALIZED: "site.initialized",
  SITE_NAME: "site.name",
  SITE_DESCRIPTION: "site.description",
  SITE_AVATAR: "site.avatar",
  SITE_FAVICON: "site.favicon",
  SITE_FOOTER: "site.footer",
  SITE_PAGE_SIZE: "site.page_size",
  THEME_ACTIVE: "theme.active",
  THEME_SETTINGS_PREFIX: "theme.settings.",
  I18N_CONFIG: "i18n.config",
  MODULES_STATES: "modules.states",
  CACHE_EPOCH: "cache.epoch",
  AUTH_SIGNING_SECRET: "auth.signing_secret",
  ADMIN_CORS_ORIGINS: "admin.cors_origins",
  OAUTH_GITHUB: "oauth.github",
  STORAGE_S3: "storage.s3",
  MEDIA_COMPRESS_JOB: "media.compress_job",
  AI_CONFIG: "ai.config",
  AI_TRANSLATE_JOB: "ai.translate_job",
  WEBHOOK_CONFIG: "webhook.config",
  COMMENTS_CONFIG: "comments.config",
  FRIENDS_CONFIG: "friends.config",
  FRIENDS_NOTICE: "friends.notice",
  TURNSTILE_PUBLIC: "turnstile.public",
  TURNSTILE_SECRET: "turnstile.secret",
  ANALYTICS_INSIGHTS_STATE: "analytics.insights.state",
  PLUGIN_DEPLOY_CONFIG: "plugins.github_app",
  PLUGIN_CONFIGS: "plugins.configs",
} as const;

export const DEFAULT_I18N_SETTINGS: I18nSettings = {
  defaultLocale: "zh-CN",
  enabledLocales: ["zh-CN", "en"],
  showUntranslatedInList: true,
};

export const DEFAULT_PUBLIC_SITE_CONFIG: PublicSiteConfig = {
  initialized: false,
  siteName: "Rin",
  siteDescription: "A fast, modular personal blog",
  siteAvatar: "",
  siteFavicon: "",
  footerHtml: "",
  activeThemeId: "classic",
  themeSettings: {},
  i18n: DEFAULT_I18N_SETTINGS,
  modules: resolveModuleStates(),
  cacheEpoch: 1,
  pageSize: 10,
  turnstileSiteKey: "",
  navPages: [],
  friendsNoticeHtml: "",
};

function safeJsonParse<T>(raw: string | undefined, fallback: T): T {
  if (!raw) {
    return fallback;
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function parseSiteSettingsRows(
  rows: ReadonlyArray<{ key: string; valueJson: string }>,
): PublicSiteConfig {
  const map = new Map<string, string>();
  for (const row of rows) {
    map.set(row.key, row.valueJson);
  }

  const initialized = safeJsonParse<boolean>(map.get(SETTING_KEYS.SITE_INITIALIZED), false);
  const siteName = safeJsonParse<string>(
    map.get(SETTING_KEYS.SITE_NAME),
    DEFAULT_PUBLIC_SITE_CONFIG.siteName,
  );
  const siteDescription = safeJsonParse<string>(
    map.get(SETTING_KEYS.SITE_DESCRIPTION),
    DEFAULT_PUBLIC_SITE_CONFIG.siteDescription,
  );
  const siteAvatar = safeJsonParse<string>(map.get(SETTING_KEYS.SITE_AVATAR), "");
  const siteFavicon = safeJsonParse<string>(map.get(SETTING_KEYS.SITE_FAVICON), "");
  const activeThemeId = safeJsonParse<string>(
    map.get(SETTING_KEYS.THEME_ACTIVE),
    DEFAULT_PUBLIC_SITE_CONFIG.activeThemeId,
  );
  const pageSizeRaw = safeJsonParse<number>(
    map.get(SETTING_KEYS.SITE_PAGE_SIZE),
    DEFAULT_PUBLIC_SITE_CONFIG.pageSize,
  );
  const cacheEpochRaw = safeJsonParse<number>(map.get(SETTING_KEYS.CACHE_EPOCH), 1);

  const i18nRaw = safeJsonParse<Partial<I18nSettings>>(map.get(SETTING_KEYS.I18N_CONFIG), {});
  const enabledLocales = Array.isArray(i18nRaw.enabledLocales)
    ? i18nRaw.enabledLocales.filter((loc): loc is SupportedLocale =>
        (SUPPORTED_LOCALES as readonly string[]).includes(loc),
      )
    : DEFAULT_I18N_SETTINGS.enabledLocales;

  const defaultLocale =
    i18nRaw.defaultLocale &&
    (SUPPORTED_LOCALES as readonly string[]).includes(i18nRaw.defaultLocale)
      ? i18nRaw.defaultLocale
      : (enabledLocales[0] ?? DEFAULT_I18N_SETTINGS.defaultLocale);

  const finalEnabled = enabledLocales.includes(defaultLocale)
    ? enabledLocales
    : [defaultLocale, ...enabledLocales];

  const moduleOverrides = safeJsonParse<Partial<Record<FeatureId, boolean>>>(
    map.get(SETTING_KEYS.MODULES_STATES),
    {},
  );

  const themeSettings = safeJsonParse<ThemeSettingValues>(
    map.get(`${SETTING_KEYS.THEME_SETTINGS_PREFIX}${activeThemeId}`),
    {},
  );
  const turnstileRaw = safeJsonParse<{ enabled?: boolean; siteKey?: string }>(
    map.get(SETTING_KEYS.TURNSTILE_PUBLIC),
    {},
  );
  const turnstileSiteKey =
    turnstileRaw.enabled && typeof turnstileRaw.siteKey === "string"
      ? turnstileRaw.siteKey.trim()
      : "";
  const friendsNoticeRaw = safeJsonParse<{ noticeMd?: string; noticeHtml?: string }>(
    map.get(SETTING_KEYS.FRIENDS_NOTICE),
    {},
  );
  const friendsNoticeHtml =
    typeof friendsNoticeRaw.noticeHtml === "string" ? friendsNoticeRaw.noticeHtml : "";
  const siteFooterRaw = safeJsonParse<{ footerMd?: string; footerHtml?: string }>(
    map.get(SETTING_KEYS.SITE_FOOTER),
    {},
  );
  const footerHtml = typeof siteFooterRaw.footerHtml === "string" ? siteFooterRaw.footerHtml : "";

  return {
    initialized: Boolean(initialized),
    siteName: siteName || DEFAULT_PUBLIC_SITE_CONFIG.siteName,
    siteDescription,
    siteAvatar,
    siteFavicon,
    footerHtml,
    activeThemeId: activeThemeId || DEFAULT_PUBLIC_SITE_CONFIG.activeThemeId,
    themeSettings,
    i18n: {
      defaultLocale,
      enabledLocales: finalEnabled,
      showUntranslatedInList:
        typeof i18nRaw.showUntranslatedInList === "boolean"
          ? i18nRaw.showUntranslatedInList
          : DEFAULT_I18N_SETTINGS.showUntranslatedInList,
    },
    modules: resolveModuleStates(moduleOverrides),
    cacheEpoch: Number.isFinite(cacheEpochRaw) && cacheEpochRaw > 0 ? cacheEpochRaw : 1,
    pageSize: Number.isFinite(pageSizeRaw) && pageSizeRaw > 0 ? pageSizeRaw : 10,
    turnstileSiteKey,
    friendsNoticeHtml,
  };
}
