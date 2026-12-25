export const momentsServerErrors = {
  "moments.invalidPayload": "动态参数无效",
  "moments.invalidBatchPayload": "批量动态操作参数无效",
  "moments.missingCreatePermission": "缺少发布动态的权限",
  "moments.createFailed": "创建动态失败",
  "moments.invalidId": "动态 ID 无效",
  "moments.notFound": "动态不存在",
  "moments.notOwner": "您不是该动态的作者，无权操作",
  "moments.invalidRenderPayload": "动态重新渲染参数无效",
  "moments.insufficientPermission": "缺少管理动态的权限",
  "moments.renderVersionMigrationRequired":
    "重新渲染旧动态前需先执行数据库迁移 0018_moment_render_version.sql",
} as const;
