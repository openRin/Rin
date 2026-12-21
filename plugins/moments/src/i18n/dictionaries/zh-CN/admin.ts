export const momentsAdmin = {
  admin: {
    moments: "动态",
  },
  adminMoments: {
    title: "动态",
    newTitle: "发布动态",
    placeholder: "使用 Markdown 记录此刻想法...",
    publish: "发布动态",
    update: "更新",
    empty: "暂无动态",
    loadMore: "加载更多",
    showingCount: "已显示 {{shown}} / {{total}}",
    loadFailed: "加载动态失败",
    saveFailed: "保存动态失败",
    batchDelete: "批量删除",
    batchDeleted: "已删除 {{count}} 条动态",
    visitPage: "访问动态页",
    taskCompile: "编译动态 Markdown",
  },
  adminConfirm: {
    deleteMomentTitle: "删除动态",
    deleteMomentDesc: "确定要删除这条动态吗？此操作不可撤销。",
    batchDeleteMomentsTitle: "批量删除动态",
    batchDeleteMomentsDesc: "确定要永久删除选中的 {{count}} 条动态吗？此操作不可撤销。",
  },
} as const;
