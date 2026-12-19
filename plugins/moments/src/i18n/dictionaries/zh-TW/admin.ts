export const momentsAdmin = {
  admin: {
    moments: "動態",
  },
  adminMoments: {
    title: "動態",
    newTitle: "發佈動態",
    placeholder: "使用 Markdown 記錄此刻想法...",
    publish: "發佈動態",
    update: "更新",
    empty: "尚無動態",
    loadFailed: "載入動態失敗",
    authFailed: "登入狀態驗證失敗",
    saveFailed: "儲存動態失敗",
    batchDelete: "批次刪除",
    batchDeleted: "已刪除 {{count}} 則動態",
    visitPage: "造訪動態頁",
    prevPage: "上一頁",
    nextPage: "下一頁",
    pageInfo: "第 {{page}} / {{totalPages}} 頁",
  },
  adminConfirm: {
    deleteMomentTitle: "刪除動態",
    deleteMomentDesc: "確定要刪除這則動態嗎？此操作無法復原。",
    batchDeleteMomentsTitle: "批次刪除動態",
    batchDeleteMomentsDesc: "確定要永久刪除選取的 {{count}} 則動態嗎？此操作無法復原。",
  },
} as const;
