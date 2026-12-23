export const revisionsServerErrors = {
  "revisions.invalidId": "無効な記事 ID です",
  "revisions.invalidRevisionId": "無効な履歴バージョン ID です",
  "revisions.notFound": "履歴バージョンが見つかりません",
  "revisions.notOwner": "この記事の履歴にアクセスする権限がありません",
  "revisions.rawHtmlAdminOnly": "生 HTML 記事のリビジョン復元はサイト管理者のみ可能です",
  "revisions.restoreConflict":
    "記事が同時に変更されました。再読み込みしてから復元をやり直してください",
} as const;
