export const commentsServerErrors = {
  "comments.validEntryIdRequired": "有効な entryId が必要です",
  "comments.invalidPayload": "コメントの入力が無効です",
  "comments.invalidParent": "親コメントが無効です",
  "comments.guestNameRequired": "ゲスト名を入力してください",
  "comments.invalidModerationPayload": "コメント審査の入力が無効です",
  "comments.invalidBatchPayload": "一括コメント操作の入力が無効です",
  "comments.invalidId": "コメント ID が無効です",
  "comments.notFound": "コメントが見つかりません",
  "comments.cooldownActive":
    "コメントの投稿間隔が短すぎます。{{seconds}}秒後にもう一度お試しください",
} as const;
