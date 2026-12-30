# Importer & Backup

`importer` runs on a zero-dependency Workers-native streaming ZIP engine for full-site backups and selective imports from Markdown, WordPress XML, or Rin archives.

**Plugin ID**: `importer` · **Default**: Yes · **Admin Entry**: System → Import/Export · **Optional Bindings**: `r2` (restores embedded images)

- **Streaming full-site backup**: Exports a human-readable `rin-export-v2` ZIP containing multilingual posts, pages, moments, comments, friends, and images.
- **Multi-format import**: Supports Markdown with YAML frontmatter, WordPress WXR XML, and Rin `v1` / `v2` archives.
- **Selective restore**: Pick which collections to restore (entries, moments, friends, comments) up to **50 MB** per upload.
- **Workers-native safety**: Streams via `CompressionStream("deflate-raw")` and rejects path-traversal entries on extraction.


## Screenshots

![Admin importer and backup console (Markdown / WordPress XML / Rin ZIP)](/screenshots/plugin-importer-admin.webp)

## Using in Admin & Supported Formats

Open **Admin → System → Import/Export** (`/import`):

- **Full backup**: Click **Export Backup** to stream `rin-backup-YYYY-MM-DD.zip`.
- **Markdown**: Parses `title`, `slug`, `summary`/`description`/`excerpt`, `date`/`published`/`publishedAt`, `cover`/`coverImage`/`avatar`, `status`, `type`, and `tags`.
- **WordPress XML**: Imports WXR posts/pages, CDATA bodies, timestamps, `post_tag`/`category` terms, and post comments (including threaded replies, moderation status, and sanitized author URLs).
- **Rin Archive**: Supports both legacy `rin-export-v1` (flat JSON) and `rin-export-v2` (`posts/<slug>/index.md`, `index.<locale>.md` + media). For v0.3.x migrations, see [Migrating from Rin v0.3.x](../guide/migration-v0.md).

<details>
<summary>Developer Reference (API, ZIP Limits, Archive Layout & curl)</summary>

### Capabilities & HTTP API (`site:manage`)

- Entrypoints: `server: ./src/server.ts`, `admin: ./src/admin.ts` (no standalone tables); `bindings: ["r2"]`
- Mount prefix: `/api/v1/admin/import`

| Method | Path | Format | Description |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/v1/admin/import/markdown` | JSON | Batch import Markdown frontmatter files |
| `POST` | `/api/v1/admin/import/wordpress` | JSON | Import WordPress WXR XML |
| `POST` | `/api/v1/admin/import/rin-archive` | `multipart/form-data` | Upload up to **50 MB** ZIP; fields: `file`, `locale`, `includeEntries`, `includeMoments`, `includeFriends`, `includeComments` |
| `GET` | `/api/v1/admin/import/export` | None | Stream `rin-export-v2` backup ZIP |

### Streaming ZIP Engine Limits (`lib/zip-native.ts`)

- Text files (JSON/Markdown/SVG) use Deflate (`8`); already-compressed images (PNG/JPEG/WebP) use Store (`0`) to save CPU.
- Guards: `MAX_ARCHIVE_UPLOAD_BYTES = 50 MB`, `MAX_ZIP_ENTRIES = 20000`, `MAX_ENTRY_BYTES = 32 MB`, `MAX_TOTAL_BYTES = 96 MB`; drops absolute and `..` paths.

### `rin-export-v2` Archive Layout

```text
rin-backup-2026-12-18.zip
├── manifest.json            # { version: "rin-export-v2", source, exportedAt }
├── comments.json            # Comments with parent links and status
├── friends.json             # Friend links and moderation status
├── posts/<slug>/
│   ├── index.md             # Primary locale (YAML frontmatter + Markdown)
│   ├── index.en.md          # Additional locales (index.<locale>.md)
│   └── ...                  # Bundled local image attachments
├── pages/<slug>/index.md    # Legacy standalone pages
└── moments/<id>/index.md    # Moments and multilingual translations
```

### Scripting with `curl`

```bash
# Download full backup ZIP (cookie or Bearer API token)
curl -L -H "Authorization: Bearer <YOUR_TOKEN>" \
  https://blog.example.com/api/v1/admin/import/export \
  -o rin-backup.zip

# Restore entries and moments only
curl -X POST -H "Authorization: Bearer <YOUR_TOKEN>" \
  -F "file=@rin-backup.zip" \
  -F "includeEntries=true" \
  -F "includeMoments=true" \
  -F "includeFriends=false" \
  -F "includeComments=false" \
  https://blog.example.com/api/v1/admin/import/rin-archive
```

</details>
