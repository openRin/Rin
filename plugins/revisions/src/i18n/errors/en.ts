export const revisionsServerErrors = {
  "revisions.invalidId": "Invalid entry ID",
  "revisions.invalidRevisionId": "Invalid revision ID",
  "revisions.notFound": "Revision not found",
  "revisions.notOwner": "You do not have permission to access revisions for this entry",
  "revisions.rawHtmlAdminOnly":
    "Only site administrators can restore revisions of raw HTML entries",
  "revisions.restoreConflict":
    "The entry was modified concurrently; please refresh and retry restore",
} as const;
