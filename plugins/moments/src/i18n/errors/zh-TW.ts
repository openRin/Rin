export const momentsServerErrors = {
  "moments.invalidPayload": "動態參數無效",
  "moments.invalidBatchPayload": "批次動態操作參數無效",
  "moments.missingCreatePermission": "缺少發布動態的權限",
  "moments.createFailed": "建立動態失敗",
  "moments.invalidId": "動態 ID 無效",
  "moments.notFound": "動態不存在",
  "moments.notOwner": "您不是此動態的作者，無權操作",
  "moments.invalidRenderPayload": "動態重新渲染參數無效",
  "moments.insufficientPermission": "缺少管理動態的權限",
  "moments.renderVersionMigrationRequired":
    "重新渲染舊動態前需先執行資料庫遷移 0018_moment_render_version.sql",
} as const;
