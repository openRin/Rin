export const momentsServerErrors = {
  "moments.invalidPayload": "モーメントの入力が無効です",
  "moments.invalidBatchPayload": "一括モーメント操作の入力が無効です",
  "moments.missingCreatePermission": "モーメントを作成する権限がありません",
  "moments.createFailed": "モーメントの作成に失敗しました",
  "moments.invalidId": "モーメント ID が無効です",
  "moments.notFound": "モーメントが見つかりません",
  "moments.notOwner": "このモーメントの所有者ではないため操作できません",
  "moments.invalidRenderPayload": "モーメント再描画の入力が無効です",
  "moments.insufficientPermission": "モーメントを管理する権限がありません",
  "moments.renderVersionMigrationRequired":
    "古いモーメントを再描画する前にデータベース移行 0018_moment_render_version.sql を実行してください",
} as const;
