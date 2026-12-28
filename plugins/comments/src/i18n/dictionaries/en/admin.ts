export const commentsAdmin = {
  admin: {
    comments: "Comments",
  },
  adminComments: {
    pending: "Pending",
    approved: "Approved",
    rejected: "Rejected",
    empty: "No comments",
    onEntry: "On {{title}}",
    approve: "Approve",
    reject: "Reject",
    loadFailed: "Failed to load comments",
    selectedCount: "{{count}} selected",
    selectComment: "Select comment by {{author}}",
    batchApprove: "Approve",
    batchReject: "Reject",
    batchDelete: "Delete",
    batchApproved: "Approved {{count}} comment(s)",
    batchRejected: "Rejected {{count}} comment(s)",
    batchDeleted: "Deleted {{count}} comment(s)",
    viewAll: "All Comments",
    viewByEntry: "By Entry",
    backToEntries: "All Entries",
    filterByEntry: "Filter by entry",
    allEntries: "All entries",
    editEntry: "Edit Entry",
    viewEntry: "View Entry",
    commentsCount: "{{count}} comment(s)",
    pendingCount: "{{count}} pending",
    latestCommentAt: "Latest comment {{time}}",
    noCommentedEntries: "No entries with comments yet",
    viewEntryComments: "View all comments on this entry",
    editTitle: "Edit Comment",
    contentLabel: "Comment Content",
    contentPlaceholder: "Enter updated comment content...",
    updated: "Comment updated",
    previewImage: "Preview attached image {{index}}",
    imagePreviewTitle: "Comment image",
  },
  adminSettings: {
    commentsRequireApproval: "Require approval for comments",
    commentsNotifyOnReply: "Email commenters when they receive a reply",
    commentsNotifyOnReplyDesc:
      "Send an email notice to the parent commenter when an approved reply is posted (requires an enabled email notification channel).",
    commentsNotifyOnApproval: "Email commenters when their pending comment is approved",
    commentsNotifyOnApprovalDesc:
      "Send an email notice to the commenter when an administrator approves their pending comment.",
    commentsCooldownSeconds: "Comment cooldown (seconds)",
    commentsCooldownSecondsDesc:
      "Minimum interval between comments from the same visitor (0 to disable, default 20s). Administrators are exempt.",
    commentsGravatarEnabled: "Show Gravatar avatars for guest comments",
    commentsGravatarEnabledDesc:
      "Hashes visitor emails server-side with MD5 to build avatar URLs without exposing raw email addresses publicly.",
    commentsGravatarBaseUrl: "Gravatar mirror base URL",
    commentsGravatarBaseUrlDesc:
      "Must use https://. Defaults to https://www.gravatar.com/avatar/; mirrors such as https://cravatar.cn/avatar/ or https://weavatar.com/avatar/ are supported.",
    commentsImagesEnabled: "Allow guests to attach images in comments",
    commentsImagesEnabledDesc:
      "Disabled by default. Images are compressed in the browser and stored isolated in D1 (separate from the R2 media library), with a 50 MB total cap and Cloudflare RATE_LIMITER edge limiting.",
    commentsImagesRequireApproval: "Require approval for comments with images",
    commentsImagesRequireApprovalDesc:
      "When enabled, non-admin comments containing images enter pending review and their images return 404 publicly until approved.",
    commentsImageMaxCount: "Max images per comment",
    commentsImageMaxCountDesc: "Allowed range: 1–4 images (default 2).",
    commentsImageMaxSizeKb: "Max compressed image size (KB)",
    commentsImageMaxSizeKbDesc:
      "Applied per image after browser compression and verified server-side. Range: 32–512 KB (default 200 KB).",
    commentsRateLimiterMissingTitle: "Cloudflare RATE_LIMITER binding not detected",
    commentsRateLimiterMissingDesc:
      "In-memory rate limiting is ineffective in Workers isolates. Bind Cloudflare's native RATE_LIMITER in wrangler.jsonc (or Dashboard) to enable edge rate limiting:",
  },
  adminConfirm: {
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
  },
} as const;
