export const mediaServerErrors = {
  "media.fileFieldRequired": 'Expected multipart form field "file"',
  "media.unsupportedFileType": "Unsupported file type. Allowed: PNG, JPEG, WebP, GIF, AVIF",
  "media.uploadFailed": "Failed to upload media",
  "media.invalidId": "Invalid media ID",
  "media.notFound": "Media asset not found",
  "media.cannotDeleteOther": "Cannot delete another user's media asset",
  "media.invalidCompressPayload": "Invalid batch thumbnail generation payload",
  "media.invalidBatchPayload": "Invalid batch media payload",
  "media.compressInProgress":
    "Thumbnail generation is currently in progress. Please wait for it to finish.",
  "media.rewriteInProgress":
    "Media URL synchronization is currently in progress. Please wait for it to finish.",
} as const;
