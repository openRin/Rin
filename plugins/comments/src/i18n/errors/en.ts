export const commentsServerErrors = {
  "comments.validEntryIdRequired": "Valid entryId is required",
  "comments.invalidPayload": "Invalid comment payload",
  "comments.invalidParent": "Invalid parent comment",
  "comments.guestNameRequired": "Guest name is required",
  "comments.invalidModerationPayload": "Invalid moderation payload",
  "comments.invalidBatchPayload": "Invalid batch comment payload",
  "comments.invalidId": "Invalid comment ID",
  "comments.notFound": "Comment not found",
  "comments.cooldownActive": "Please wait {{seconds}}s before posting another comment",
  "comments.imagesDisabled": "Image uploads in comments are disabled",
  "comments.imagePayloadTooLarge": "Comment request payload is too large",
  "comments.imageCountExceeded": "At most {{max}} image(s) are allowed per comment",
  "comments.imageSizeExceeded": "Each comment image must be at most {{maxKb}} KB",
  "comments.imageInvalidType": "Only valid WebP, JPEG, PNG, and GIF images are supported",
  "comments.imageRateLimited":
    "Too many image comments. Please wait {{seconds}}s before trying again",
  "comments.imageStorageQuotaExceeded": "Comment image storage limit has been reached",
  "comments.imageMigrationRequired":
    "Database migration 0019_comment_images.sql is required before accepting comment images",
} as const;
