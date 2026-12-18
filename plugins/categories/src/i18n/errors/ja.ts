export const categoriesServerErrors = {
  "categories.invalidId": "無効なカテゴリー ID です。",
  "categories.invalidPayload": "カテゴリーのリクエスト内容が無効です。",
  "categories.invalidSlug": "スラッグには文字または数字を含める必要があります。",
  "categories.notFound": "カテゴリーが見つかりません。",
  "categories.parentNotFound": "指定された親カテゴリーが見つかりません。",
  "categories.slugExists": "スラッグ「{{slug}}」は既に使用されています。",
  "categories.cycleDetected":
    "カテゴリーを自身または子孫カテゴリーの配下に移動することはできません。",
  "categories.insufficientPermission": "カテゴリーを表示する権限がありません。",
} as const;
