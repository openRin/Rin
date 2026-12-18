export const importerAdmin = {
  admin: {
    importer: "Importer",
  },
  adminImporter: {
    tabMarkdown: "Markdown",
    tabWordPress: "WordPress XML",
    tabRinArchive: "Rin Backup (.zip)",
    exportBackup: "Export Backup (.zip)",
    selectScopes: "Content to import",
    scopeEntries: "Posts & Pages",
    scopeMoments: "Moments",
    scopeFriends: "Friends",
    scopeComments: "Comments",
    selectAtLeastOne: "Select at least one content type to import",
    uploadDropHint: "Click or drag files here to upload",
    archiveHint:
      "Supports rin-export-v1 .zip archives exported from Rin (entries, images, aliases, moments, comments, friends)",
    archiveMissing: "Please select a .zip backup archive first",
    mediaLine: "Imported {{count}} image(s) into media storage",
    filesReady: "{{count}} file(s) ready",
    mdPlaceholder: "---\ntitle: My Post\nslug: my-post\ntags: [rin, blog]\n---\nHello world...",
    wpPlaceholder: "Paste WordPress WXR XML...",
    runImport: "Run Import",
    importing: "Importing...",
    completed: "Import completed",
    summaryLine:
      "Entries: {{entries}} · Moments: {{moments}} · Friends: {{friends}} · Comments: {{comments}} · Skipped: {{skipped}}",
    errorsPrefix: "Errors: ",
    importFailed: "Import failed",
  },
} as const;
