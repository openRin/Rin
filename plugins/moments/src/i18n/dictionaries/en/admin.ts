export const momentsAdmin = {
  admin: {
    moments: "Moments",
  },
  adminMoments: {
    title: "Moments",
    newTitle: "New Moment",
    placeholder: "Write a short note in Markdown...",
    publish: "Publish",
    update: "Update",
    empty: "No moments yet",
    loadFailed: "Failed to load moments",
    authFailed: "Authentication failed",
    saveFailed: "Failed to save moment",
    batchDelete: "Delete",
    batchDeleted: "Deleted {{count}} moment(s)",
    visitPage: "View Moments",
    prevPage: "Previous",
    nextPage: "Next",
    pageInfo: "Page {{page}} of {{totalPages}}",
  },
  adminConfirm: {
    deleteMomentTitle: "Delete moment",
    deleteMomentDesc: "Are you sure you want to delete this moment? This action cannot be undone.",
    batchDeleteMomentsTitle: "Delete moments",
    batchDeleteMomentsDesc:
      "Permanently delete {{count}} selected moment(s)? This action cannot be undone.",
  },
} as const;
