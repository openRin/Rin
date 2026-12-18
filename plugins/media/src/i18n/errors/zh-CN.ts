export const mediaServerErrors = {
  "media.fileFieldRequired": "缺少表单文件字段“file”",
  "media.unsupportedFileType": "不支持的文件类型，仅支持 PNG、JPEG、WebP、GIF、AVIF",
  "media.uploadFailed": "媒体上传失败",
  "media.invalidId": "媒体资源 ID 无效",
  "media.notFound": "媒体资源不存在",
  "media.cannotDeleteOther": "不能删除其他用户的媒体资源",
  "media.invalidCompressPayload": "批量生成缩略图请求参数无效",
  "media.invalidBatchPayload": "批量媒体操作参数无效",
  "media.compressInProgress": "缩略图生成任务正在进行中，请等待完成后再操作",
  "media.rewriteInProgress": "媒体链接同步任务正在进行中，请等待完成后再操作",
} as const;
