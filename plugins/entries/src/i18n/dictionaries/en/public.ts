export const entriesPublic = {
  nav: {
    archive: "Archive",
  },
  entry: {
    readingTime: "{{minutes}} min read",
    publishedOn: "Published",
    updatedOn: "Updated",
    pinned: "Pinned",
    untranslatedNotice:
      "This entry is not yet translated into {{requested}}. Showing the {{resolved}} version.",
    emptyPosts: "No published entries yet.",
    aiSummaryTitle: "AI Summary",
    expandTable: "Expand table",
  },
  archive: {
    title: "Archive",
    subtitle: "Published posts by year",
    empty: "No archived posts yet.",
    postCount: "{{count}} posts",
  },
} as const;
