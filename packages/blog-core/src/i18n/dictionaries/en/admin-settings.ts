export const blogAdminSettings = {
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
    entriesReadingSection: "Display & Reading",
    siteFooterRaw: "Custom Footer (Markdown / HTML, max 128 KB)",
    siteFooterRawPlaceholder:
      "Supports Markdown and raw HTML/CSS/JS (up to 128 KB), e.g. [Privacy](/privacy)",
    pageSize: "Entries per Page",
    showUntranslated: "Show untranslated entries in secondary feeds",
    rewriteMediaUrls: "Sync Existing Media URLs",
    rewriteMediaUrlsQueued: "Queued background job to update existing media and article URLs",
    rewriteMediaUrlsRunning:
      "Syncing existing media URLs in background ({{count}} records updated)...",
    rewriteMediaUrlsRunningHint:
      "Running in Queue chunks; page caches will refresh automatically when done",
    rewriteMediaUrlsCompleted: "Finished syncing existing media URLs ({{count}} records updated)",
    rewriteMediaUrlsNoChanges: "All existing media URLs are already up to date",
    rewriteMediaUrlsFailed: "Failed to sync existing media URLs: {{error}}",
    commentsRequireApproval: "Require approval for comments",
    friendsAutoAccept: "Auto-approve friend applications",
  },
  adminConfirm: {
    deleteEntryTitle: "Delete entry",
    deleteEntryDesc: 'Are you sure you want to delete "{{title}}"? This action cannot be undone.',
    batchDeleteEntriesTitle: "Delete entries",
    batchDeleteEntriesDesc:
      "Permanently delete {{count}} selected item(s)? This action cannot be undone.",
    deleteCommentTitle: "Delete comment",
    deleteCommentDesc:
      "Are you sure you want to delete the comment by {{author}}? This action cannot be undone.",
    rejectCommentTitle: "Reject comment",
    rejectCommentDesc: "Reject the comment by {{author}}? It will be hidden from public pages.",
    batchRejectCommentsTitle: "Reject comments",
    batchRejectCommentsDesc:
      "Reject {{count}} selected comment(s)? They will be hidden from public pages.",
    batchDeleteCommentsTitle: "Delete comments",
    batchDeleteCommentsDesc:
      "Permanently delete {{count}} selected comment(s)? This action cannot be undone.",
    deleteFriendTitle: "Delete friend link",
    deleteFriendDesc: 'Are you sure you want to delete "{{name}}"? This action cannot be undone.',
    rejectFriendTitle: "Reject friend link",
    rejectFriendDesc: 'Reject the friend link application from "{{name}}"?',
    batchRejectFriendsTitle: "Reject friend links",
    batchRejectFriendsDesc:
      "Reject {{count}} selected friend link(s)? They will be hidden from public pages.",
    batchDeleteFriendsTitle: "Delete friend links",
    batchDeleteFriendsDesc:
      "Permanently delete {{count}} selected friend link(s)? This action cannot be undone.",
    deleteMomentTitle: "Delete moment",
    deleteMomentDesc: "Are you sure you want to delete this moment? This action cannot be undone.",
    batchDeleteMomentsTitle: "Delete moments",
    batchDeleteMomentsDesc:
      "Permanently delete {{count}} selected moment(s)? This action cannot be undone.",
    deleteMediaTitle: "Delete media asset",
    deleteMediaDesc: 'Are you sure you want to delete "{{key}}"? Images referencing it will break.',
    deleteMediaInUseDesc:
      '"{{key}}" is currently referenced {{count}} time(s)! Deleting it will break images where it is used. Continue?',
    batchDeleteMediaTitle: "Delete media assets",
    batchDeleteMediaDesc:
      "Permanently delete {{count}} selected media file(s) ({{size}})? This also removes them from storage and cannot be undone.",
    batchDeleteMediaInUseDesc:
      "{{inUse}} of {{count}} selected media file(s) ({{size}}) are currently referenced! Deleting them will break images where they are used. Continue?",
    cleanupMediaTitle: "Clean up unused media",
    cleanupMediaDesc:
      "Permanently delete {{count}} unreferenced media file(s) ({{size}})? This also removes them from storage and cannot be undone.",
    removeLocaleTitle: "Remove locale version",
    removeLocaleDesc: 'Remove the "{{locale}}" translation from this draft?',
    removeCurrentLocale: "Remove current locale ({{locale}})",
  },
} as const;
