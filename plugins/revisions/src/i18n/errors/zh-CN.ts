export const revisionsServerErrors = {
  "revisions.invalidId": "无效的文章 ID",
  "revisions.invalidRevisionId": "无效的历史版本 ID",
  "revisions.notFound": "未找到该历史版本",
  "revisions.notOwner": "无权访问该文章的历史版本",
  "revisions.rawHtmlAdminOnly": "仅站点管理员可以恢复原始 HTML 内容的修订版本",
  "revisions.restoreConflict": "文章已被并发修改，请刷新后重试恢复",
} as const;
