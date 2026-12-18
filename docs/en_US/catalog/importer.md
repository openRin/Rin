# Importer & Backup

`importer` (`@openrin/plugin-importer`) is Rin's official content import and full-site backup plugin. Built entirely on Workers-native APIs (`CompressionStream("deflate-raw")` and `DecompressionStream("deflate-raw")`), it supports batch Markdown frontmatter import, WordPress WXR XML migration, and streaming export/selective restore of Rin archives (`rin-export-v1` and `rin-export-v2`).

## Architecture & Directory Layout

Source lives in `plugins/importer/`. It owns no separate D1 tables and writes directly to Rin's content and social tables:

```text
plugins/importer/
├── rin.plugin.json
├── package.json
└── src/
    ├── server.ts                            # Server entry: lazily mounts /v1/admin/import
    ├── admin.ts                             # Admin entry: registers /import route & system nav item
    ├── server/
    │   └── importer.ts                      # HTTP handlers & 50 MB upload guard
    ├── lib/
    │   ├── zip-native.ts                    # Workers-native streaming ZIP writer & safe unzipper
    │   ├── archive-types.ts                 # Rin archive v1/v2 data structures
    │   ├── archive-yaml.ts                  # Frontmatter serializer & relative path resolver
    │   ├── archive-writer.ts                # Rin archive ZIP builder
    │   ├── archive-reader.ts                # v1 JSON & v2 Markdown folder archive reader
    │   ├── archive-media.ts                 # Image URL extractor, MIME detector & SVG check
    │   ├── importer-parsers.ts              # Markdown frontmatter & WordPress WXR XML parsers
    │   ├── importer-entries.ts              # Markdown / WordPress import orchestrator
    │   ├── importer-entries-batch.ts        # D1 batched entry & tag persistence
    │   ├── importer-archive.ts              # Archive export/import facade
    │   ├── importer-archive-export.ts       # Streaming full backup exporter
    │   ├── importer-archive-import.ts       # Archive extraction, media upload & restore coordinator
    │   ├── importer-archive-import-media.ts # Uploads embedded images to R2 and rewrites links
    │   ├── importer-archive-import-content.ts # Restores entries, pages & moments
    │   ├── importer-archive-import-social.ts  # Restores comments & friends
    │   └── importer-archive-import-persist.ts # D1 persistence & cache epoch bump
    └── admin/
        ├── ImporterPage.vue                 # Import & one-click backup UI
        └── api.ts                           # Admin API client & cache invalidation
```

### Workers-Native Streaming ZIP Engine (`lib/zip-native.ts`)

- `GET /api/v1/admin/import/export` streams ZIP chunks via `createNativeZipStream` without buffering the entire archive in Worker memory.
- Text assets (JSON, Markdown, SVG) use raw Deflate (method `8`), while already-compressed raster images use Store (method `0`) to conserve Worker CPU.
- `unzipNative` validates every path via `isSafeZipPath`, rejecting absolute paths and `..` traversal segments.

## Manifest & Capabilities

| Field | Value |
| --- | --- |
| `manifestVersion` | `2` |
| `id` | `importer` |
| `kind` | `plugin` |
| `defaultEnabled` | `true` |
| `server` | `./src/server.ts` |
| `admin` | `./src/admin.ts` |
| `serverCapabilities.routes` | `["/v1/admin/import"]` |

Server dependencies: `inject: ["router"]`.

## HTTP API Reference

All endpoints are mounted under `/api/v1/admin/import` and require `site:manage`:

| Method & Path | Payload | Description |
| --- | --- | --- |
| `POST /api/v1/admin/import/markdown` | JSON (`ImportMarkdownSchema`) | Batch-imports Markdown items with YAML frontmatter (`title`, `slug`, `summary`/`description`/`excerpt`, `date`/`published`/`publishedAt`, `cover`/`coverImage`/`avatar`, `status`, `type`, and inline or multi-line `tags`). |
| `POST /api/v1/admin/import/wordpress` | JSON (`ImportWordPressSchema`) | Parses WordPress WXR XML posts, CDATA content, dates, and `post_tag`/`category` taxonomies. |
| `POST /api/v1/admin/import/rin-archive` | `multipart/form-data` | Uploads a Rin ZIP archive up to **50 MB**. Fields: `file` (required), `locale` (optional fallback locale), `includeEntries`, `includeMoments`, `includeFriends`, `includeComments` (all default to `true`; at least one must be enabled). |
| `GET /api/v1/admin/import/export` | None | Streams `rin-backup-YYYY-MM-DD.zip` (`Content-Type: application/zip`) in `rin-export-v2` format containing all entries, pages, moments, comments, friends, and embedded media. |

### Rin Archive Structure (`rin-export-v2` & `rin-export-v1`)

`archive-reader.ts` reads both legacy `rin-export-v1` archives (flat JSON files: `feeds.json`, `moments.json`, `comments.json`, `friends.json`, `images.json`) and the modern human-readable `rin-export-v2` directory format:

```text
rin-backup-2026-12-18.zip
├── manifest.json            # { version: "rin-export-v2", source: "next", exportedAt }
├── comments.json            # Site comments with parent linkage & moderation status
├── friends.json             # Friend links & approval state
├── posts/<slug>/
│   ├── index.md             # Primary locale entry (YAML frontmatter + Markdown)
│   ├── index.en.md          # Additional translations (index.<locale>.md)
│   └── ...                  # Co-located media files
├── pages/<slug>/
│   └── index.md             # Standalone pages
└── moments/<id>/
    └── index.md             # Moments & optional translations
```

## Database Tables & Migrations

No dedicated database tables or migrations. Imports write into existing blog tables (`entries`, `entry_translations`, `tags`, `entry_tags`, `moments`, `comments`, `friends`, `media`) and bump the cache epoch upon completion.

## Usage & Extension Examples

### Admin UI Entry

`src/admin.ts` mounts `/import` under the **System** sidebar section (`order: 30`).

### Scripted Backup & Selective Restore

```bash
# Download a full backup archive
curl -L -H "Authorization: Bearer <YOUR_TOKEN>" \
  https://blog.example.com/api/v1/admin/import/export \
  -o rin-backup.zip

# Restore only entries and moments
curl -X POST -H "Authorization: Bearer <YOUR_TOKEN>" \
  -F "file=@rin-backup.zip" \
  -F "includeEntries=true" \
  -F "includeMoments=true" \
  -F "includeFriends=false" \
  -F "includeComments=false" \
  https://blog.example.com/api/v1/admin/import/rin-archive
```

### Migrating from Other Platforms

To build a custom migrator (for Hexo, Hugo, Ghost, etc.), either package exported posts and co-located assets into a `rin-export-v2` ZIP and upload it to `/api/v1/admin/import/rin-archive` (preserving multilingual translations and embedded images), or submit batches of Markdown documents to `/api/v1/admin/import/markdown`.
