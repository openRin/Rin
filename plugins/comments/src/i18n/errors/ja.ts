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
  "comments.imagesDisabled": "コメントへの画像添付は無効になっています",
  "comments.imagePayloadTooLarge": "コメントのリクエストサイズが大きすぎます",
  "comments.imageCountExceeded": "1件のコメントにつき最大 {{max}} 枚まで添付できます",
  "comments.imageSizeExceeded": "コメント画像は1枚あたり {{maxKb}} KB 以下にしてください",
  "comments.imageInvalidType": "有効な WebP、JPEG、PNG、GIF 画像のみ対応しています",
  "comments.imageRateLimited":
    "画像付きコメントの送信回数が上限に達しました。{{seconds}}秒後にもう一度お試しください",
  "comments.imageStorageQuotaExceeded": "コメント画像の保存容量上限に達しました",
  "comments.imageMigrationRequired":
    "コメント画像機能を利用する前にデータベース移行 0019_comment_images.sql を実行してください",
} as const;
