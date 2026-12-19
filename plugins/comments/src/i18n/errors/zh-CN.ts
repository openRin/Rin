export const commentsServerErrors = {
  "comments.validEntryIdRequired": "请提供有效的文章 ID",
  "comments.invalidPayload": "评论参数无效",
  "comments.invalidParent": "父级评论无效",
  "comments.guestNameRequired": "请填写访客昵称",
  "comments.invalidModerationPayload": "评论审核参数无效",
  "comments.invalidBatchPayload": "批量评论操作参数无效",
  "comments.invalidId": "评论 ID 无效",
  "comments.notFound": "评论不存在",
  "comments.cooldownActive": "评论过于频繁，请 {{seconds}} 秒后再试",
} as const;
