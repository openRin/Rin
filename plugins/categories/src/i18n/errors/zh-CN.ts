export const categoriesServerErrors = {
  "categories.invalidId": "无效的分类 ID。",
  "categories.invalidPayload": "分类请求参数无效。",
  "categories.invalidSlug": "分类别名必须包含字母或数字。",
  "categories.notFound": "未找到该分类。",
  "categories.parentNotFound": "指定的父级分类不存在。",
  "categories.slugExists": "分类别名「{{slug}}」已存在。",
  "categories.cycleDetected": "不能将分类设为自身或其子分类的下级。",
  "categories.insufficientPermission": "权限不足，无法查看分类。",
} as const;
