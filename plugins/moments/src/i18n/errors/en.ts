export const momentsServerErrors = {
  "moments.invalidPayload": "Invalid moment payload",
  "moments.invalidBatchPayload": "Invalid batch moment payload",
  "moments.missingCreatePermission": "Insufficient permissions to create moments",
  "moments.createFailed": "Failed to create moment",
  "moments.invalidId": "Invalid moment ID",
  "moments.notFound": "Moment not found",
  "moments.notOwner": "You do not own this moment",
  "moments.invalidRenderPayload": "Invalid moment re-render payload",
  "moments.insufficientPermission": "Insufficient permissions to manage moments",
  "moments.renderVersionMigrationRequired":
    "Database migration 0018_moment_render_version.sql is required before re-rendering outdated moments",
} as const;
