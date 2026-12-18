export const mediaServerErrors = {
  "media.fileFieldRequired": "缺少表單檔案欄位「file」",
  "media.unsupportedFileType": "不支援的檔案類型，僅支援 PNG、JPEG、WebP、GIF、AVIF",
  "media.uploadFailed": "媒體上傳失敗",
  "media.invalidId": "媒體資源 ID 無效",
  "media.notFound": "媒體資源不存在",
  "media.cannotDeleteOther": "不能刪除其他使用者的媒體資源",
  "media.invalidCompressPayload": "批次產生縮圖請求參數無效",
  "media.invalidBatchPayload": "批次媒體操作參數無效",
  "media.compressInProgress": "縮圖產生任務正在進行中，請等待完成後再操作",
  "media.rewriteInProgress": "媒體連結同步任務正在進行中，請等待完成後再操作",
} as const;
