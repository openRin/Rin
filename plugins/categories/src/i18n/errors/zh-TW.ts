export const categoriesServerErrors = {
  "categories.invalidId": "無效的分類 ID。",
  "categories.invalidPayload": "分類請求參數無效。",
  "categories.invalidSlug": "分類別名必須包含字母或數字。",
  "categories.notFound": "找不到此分類。",
  "categories.parentNotFound": "指定的上層分類不存在。",
  "categories.slugExists": "分類別名「{{slug}}」已存在。",
  "categories.cycleDetected": "無法將分類設為自身或其子分類的下層。",
  "categories.insufficientPermission": "權限不足，無法檢視分類。",
} as const;
