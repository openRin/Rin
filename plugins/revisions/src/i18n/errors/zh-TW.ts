export const revisionsServerErrors = {
  "revisions.invalidId": "無效的文章 ID",
  "revisions.invalidRevisionId": "無效的歷史版本 ID",
  "revisions.notFound": "找不到該歷史版本",
  "revisions.notOwner": "無權存取該文章的歷史版本",
  "revisions.rawHtmlAdminOnly": "僅站點管理員可以還原原始 HTML 內容的修訂版本",
  "revisions.restoreConflict": "文章已被並發修改，請重新整理後重試還原",
} as const;
