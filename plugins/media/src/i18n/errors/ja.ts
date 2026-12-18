export const mediaServerErrors = {
  "media.fileFieldRequired": "マルチパートフォームの「file」フィールドが必要です",
  "media.unsupportedFileType": "未対応のファイル形式です（PNG、JPEG、WebP、GIF、AVIF のみ対応）",
  "media.uploadFailed": "メディアのアップロードに失敗しました",
  "media.invalidId": "メディア ID が無効です",
  "media.notFound": "メディアアセットが見つかりません",
  "media.cannotDeleteOther": "他のユーザーのメディアアセットは削除できません",
  "media.invalidCompressPayload": "サムネイル一括生成のリクエストパラメータが無効です",
  "media.invalidBatchPayload": "一括メディア操作の入力が無効です",
  "media.compressInProgress": "サムネイル生成タスクが実行中です。完了してから再度お試しください",
  "media.rewriteInProgress": "メディア URL 同期タスクが実行中です。完了してから再度お試しください",
} as const;
