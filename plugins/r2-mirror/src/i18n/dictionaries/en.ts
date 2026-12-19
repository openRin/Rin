export const r2MirrorAdmin = {
  adminSettings: {
    mirrorBannerTitle: "Generate Initial Static Page Cache",
    mirrorBannerDesc:
      "Static page cache bucket ({{name}}) is bound, but no static HTML pages have been generated yet. Sync once to populate the cache; future edits update automatically.",
    mirrorStaleTitle: "Static page cache needs refresh",
    mirrorStaleBadge: "Needs refresh",
    mirrorStaleDesc:
      "Site-wide changes (such as theme, settings, or modules) have been saved but are not yet reflected in the R2 static page cache. Finish all adjustments first, then refresh once.",
    mirrorRebuildNow: "Refresh Static Cache",
    mirrorRebuildRequiredToast:
      'Changes saved. Site-wide updates wait for a manual refresh—click "Refresh Static Cache" in the bottom-right prompt once you finish adjusting.',
    mirrorUnifiedTitle: "Outdated posts & static cache need refresh",
    mirrorUnifiedDesc:
      "{{count}} post(s) use an older render format and will be updated before refreshing the static cache.",
    mirrorUnifiedAction: "Update & refresh",
    mirrorRerenderPreparing: "Preparing render updates...",
    mirrorRerenderProgress: "Updating outdated renders ({{done}}/{{total}})",
    mirrorRerenderHint:
      "The R2 static page cache will refresh automatically afterward. Keep this tab open.",
    mirrorRerenderPartialFailed:
      "Updated {{completed}} post(s), {{failed}} failed. Static cache refresh was aborted.",
    mirrorRerenderFailed: "Failed to update outdated renders. Static cache refresh was aborted.",
    mirrorSection: "Static Page Cache",
    r2CacheSection: "Cache Policy",
    r2CacheSectionDesc:
      'Configure Cache-Control headers for cached static HTML pages and media objects in R2. HTML pages omit max-age by default (no-cache); saving marks the static cache for refresh—click "Refresh Static Cache" when ready.',
    r2CacheHtmlTitle: "HTML Pages",
    r2CacheHtmlDesc: "Posts, pages, home, archives, and tags (no-cache by default, no max-age)",
    r2CacheFeedsTitle: "Feeds & Sitemap",
    r2CacheFeedsDesc: "RSS, Atom, JSON Feed, and sitemap.xml",
    r2CacheMediaTitle: "Media Objects",
    r2CacheMediaDesc: "Newly uploaded media & variants (/blob/*) in R2 metadata and responses",
    r2CachePolicyLabel: "Cache Policy",
    r2CachePolicyNoCache: "Revalidate every request (no-cache)",
    r2CachePolicyRevalidate: "Edge cache + browser revalidate (public, no-cache)",
    r2CachePolicyPublic: "Public TTL (public, max-age)",
    r2CachePolicyImmutable: "Immutable forever (immutable)",
    r2CachePolicyNoStore: "Disable caching (no-store)",
    r2CachePolicyCustom: "Custom Cache-Control",
    r2CacheMaxAge: "max-age (seconds)",
    r2CacheSMaxAge: "s-maxage (seconds, optional)",
    r2CacheSwr: "stale-while-revalidate (seconds, optional)",
    r2CacheCustomHeader: "Custom Cache-Control header",
    r2CachePreview: "Effective header",
    mirrorSectionDesc:
      "Pre-renders public pages as static HTML in Cloudflare R2 for static-site speed. Individual posts, edits, and comments update automatically; site-wide changes (themes, settings, modules, or imports) mark the cache for a manual one-click full refresh.",
    mirrorSyncedPages: "{{count}} static pages cached",
    mirrorSyncNow: "Sync Static Cache",
    mirrorRebuild: "Rebuild Static Cache",
    mirrorSyncing: "Syncing...",
    mirrorSynced: "Static page cache updated: {{written}} file(s) written in {{durationMs}} ms.",
    mirrorSyncFailed: "Failed to update static page cache",
    mirrorSyncStarted: "Background static cache refresh started — safe to leave or close this tab.",
    mirrorProgressPreparing: "Preparing background static cache refresh...",
    mirrorProgressRunning:
      "Refreshing static page cache in background: {{completed}} / {{total}} pages ({{percent}}%)",
    mirrorBackgroundHint:
      "Runs in the background on Cloudflare Workers — you can safely leave this page or close your browser.",
  },
} as const;
