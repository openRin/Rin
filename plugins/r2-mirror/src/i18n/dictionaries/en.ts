export const r2MirrorAdmin = {
  adminSettings: {
    mirrorBannerTitle: "Initial R2 Mirror Sync Recommended",
    mirrorBannerBadge: "Initial Sync",
    mirrorBannerDesc:
      "Static mirror bucket ({{name}}) is bound, but initial HTML pages have not been mirrored yet. Sync once to populate the mirror; future edits sync automatically.",
    mirrorStaleTitle: "Site static mirror needs refresh",
    mirrorStaleBadge: "Needs refresh",
    mirrorStaleDesc:
      "Site-wide changes (such as theme, settings, or modules) have been saved but are not yet synced to the R2 static mirror. Finish all adjustments first, then click once to rebuild.",
    mirrorRebuildNow: "Refresh Site Mirror",
    mirrorRebuildRequiredToast:
      'Changes saved. Site-wide updates wait for a manual rebuild—click "Refresh Site Mirror" in the bottom-right prompt once you finish adjusting.',
    mirrorSection: "R2 Static Mirror",
    r2CacheSection: "R2 Cache Policy",
    r2CacheSectionDesc:
      'Configure Cache-Control headers for R2 static mirror pages and media objects. HTML pages omit max-age by default (no-cache); saving marks the static mirror for refresh—click "Refresh Site Mirror" when ready.',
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
      "Write-through mirroring syncs individual posts, edits, and comments automatically. Site-wide changes (themes, settings, modules, or imports) mark the mirror as needing a manual one-click full rebuild.",
    mirrorSyncedPages: "{{count}} pages mirrored",
    mirrorSyncNow: "Sync Mirror Now",
    mirrorRebuild: "Rebuild Mirror",
    mirrorSyncing: "Syncing...",
    mirrorSynced: "Mirror synced: {{written}} file(s) written in {{durationMs}} ms.",
    mirrorSyncFailed: "Failed to sync static mirror",
    mirrorSyncStarted: "Background mirror sync started — safe to leave or close this tab.",
    mirrorProgressPreparing: "Preparing background mirror sync...",
    mirrorProgressRunning:
      "Syncing static mirror in background: {{completed}} / {{total}} pages ({{percent}}%)",
    mirrorBackgroundHint:
      "Runs in the background on Cloudflare Workers — you can safely leave this page or close your browser.",
  },
} as const;
