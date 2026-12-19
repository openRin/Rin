export const commentsServerErrors = {
  "comments.validEntryIdRequired": "請提供有效的文章 ID",
  "comments.invalidPayload": "留言參數無效",
  "comments.invalidParent": "父層留言無效",
  "comments.guestNameRequired": "請填寫訪客暱稱",
  "comments.invalidModerationPayload": "留言審核參數無效",
  "comments.invalidBatchPayload": "批次評論操作參數無效",
  "comments.invalidId": "留言 ID 無效",
  "comments.notFound": "留言不存在",
  "comments.cooldownActive": "留言過於頻繁，請 {{seconds}} 秒後再試",
} as const;
