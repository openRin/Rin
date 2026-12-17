# Blogger User Handbook

This handbook is written for site owners and authors using Rin every day. It walks through every built-in and opt-in plugin organized by real blogging workflows. All paths below refer to the Admin panel (`/admin`) and the public site (`/`).

## End-to-End Publishing & Delivery Flow

In Rin, post publishing, async AI processing, and R2 static mirror updates are coordinated through `TASK_QUEUE` so saving in Admin stays fast:

```mermaid
flowchart LR
  Author["Author publishes/updates entry (/admin/entries)"] --> D1["Write to D1 Database (DB)"]
  D1 --> FTS["search plugin updates FTS5 index"]
  D1 --> Queue["Enqueue job to Cloudflare Queue (TASK_QUEUE)"]
  Queue --> Mirror["Render static HTML & write to R2 (SITE_BUCKET)"]
  Queue --> AI["ai-summary / entries runs async summary or translation"]
  Reader["Reader visits public page"] --> CDN["Served directly from Cloudflare CDN + R2 Mirror"]
```

---

## 1. Content & Media (`entries`, `tags`, `media`)

### Posts & Standalone Pages (`entries`)

- **Posts (`/admin/entries`)**: Create, filter, batch-manage, or edit articles (`/admin/entries/new`, `/admin/entries/:id`).
- **Pages (`/admin/pages`)**: Create standalone pages such as About or Resume (served at `/<slug>`, while posts are served at `/post/<slug>`).
- **Markdown Capabilities**: The editor supports GitHub Flavored Markdown (GFM), syntax highlighting, and rich blocks:
  - **Callouts**: Supports `[!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]`, and `[!CAUTION]`:
    ```markdown
    > [!TIP]
    > Helpful callout content with optional custom title.
    ```
  - **KaTeX Math**: Inline `$E = mc^2$` and block `$$ ... $$` equations.
  - **Mermaid Diagrams**: Fenced ```` ```mermaid ```` blocks, lazy-loaded on the client.
- **Multilingual Translations**: Use the locale tabs at the top of the entry editor to maintain translated titles, summaries, and Markdown bodies for each enabled locale (`zh-CN`, `en`, `zh-TW`, `ja`).
- **Cover Images & Unified Cropper**: The entry settings dialog includes the unified image uploader (`RinImageUpload`), supporting local upload, remote URL import, and interactive aspect-ratio cropping.

### Tags (`tags`)

- Add or pick tags while editing an entry. Published tags automatically populate the tag cloud page (`/tags`), individual tag archives (`/tags/<slug>`), and the XML sitemap.

### Media Library (`media`)

- **Media Library (`/admin/media`)**: Manage entry images, site avatars/favicons, and localized friend avatars in one place.
- **Signed Direct Uploads**: When Cloudflare R2 (`MEDIA_BUCKET`) or S3-compatible storage is configured, uploads go directly from browser to object storage (`presign` → `PUT` → `complete`) with optimized image variants.
- **Unused Media Cleanup**: Switch to the **Unused** filter in `/admin/media` to inspect assets with a reference count of `0`, and click **Cleanup Unused** to delete orphaned files from both storage and D1.

---

## 2. Community & Discovery (`moments`, `comments`, `friends`, `search`)

### Moments (`moments`)

- Publish short-form status updates and microblog notes at **Admin → Moments** (`/admin/moments`), rendered publicly at `/moments` with multilingual and Markdown support.

### Comments & Anti-Spam (`comments`)

- **Moderation (`/admin/comments`)**: Browse comments globally or per entry, and approve, reject, or delete submissions.
- **Require Approval**: Enable **Require approval** (`comments.requireApproval`) in **Site Settings → Comments** to hold new guest comments in the pending queue.
- **Cloudflare Turnstile**: Enable Turnstile in **Site Settings → Moderation** with your `Site Key` and `Secret Key` to protect both the public comment form and the friend-link application form.
- **Webhooks**: Configure `webhook.url` and `webhook.secret` in **Site Settings → Webhook** to receive signed notifications for new comments and site events.

### Friend Links (`friends`)

- **Admin Management (`/admin/friends`)**: Add, edit, reorder, or review friend link submissions.
- **Public Self-Service Application (`/friends`)**: Visitors can apply directly on the Friends page using an interactive avatar cropper (upload or URL) and Turnstile verification. You can optionally enable **Auto-accept** (`friends.autoAccept`) in **Site Settings → Friends**.
- **Cron Health Check**: When a Cron Trigger is configured on your Worker, `friends` periodically probes friend URLs and updates reachability status.

### Full-Text Search (`search`)

- Built on D1 `FTS5` virtual tables with automatic index updates whenever entries are created, updated, or deleted.
- Readers can access `/search` (or `/search?q=keyword`) from the header navigation for debounced multi-lingual search.

---

## 3. Appearance, Settings & Caching (`themes`, Site Settings, `r2.cache`)

### Theme Switching & Settings (`themes`)

- Open **Admin → Themes** (`/admin/themes`) to switch between bundled themes (built-in `classic`, or community themes such as `openRin/theme-shiue#main`).
- Each theme's `settingsSchema` renders automatically as editable controls on the Themes page.

### Site Settings (`/admin/settings`)

- **General**: Configure site name, description, and Markdown footer (with live preview).
- **Site Avatar & Static Favicon**: Upload or import via URL using the built-in cropper (`1:1` circle 512px for avatar; `1:1` rounded WebP 256px for favicon), or click **Use Admin Avatar** as a starting point.
- **Localization & Pagination**: Choose `defaultLocale`, toggle `enabledLocales`, set `pageSize` (`1`–`50`), and decide whether untranslated posts appear in localized lists (`showUntranslatedInList`).
- **CORS Origins**: Whitelist external origins allowed to call public endpoints.

### R2 Cache Policy Tuning (`r2.cache`)

When `SITE_BUCKET` is bound for the [R2 Write-Through Mirror](../r2-mirror.md), **Site Settings → R2 Cache Policy** lets you tune `Cache-Control` headers per resource group with live header preview:

| Resource Group | Default Header | Purpose |
| :--- | :--- | :--- |
| **HTML Pages** (`html`) | `no-cache` | Revalidates freshness so newly published or edited pages appear immediately while served from R2 |
| **Feeds & Sitemap** (`feeds`) | `public, max-age=300, s-maxage=600` | Short browser and edge caching for RSS/Atom feeds and sitemaps |
| **Static Media** (`media`) | `public, max-age=31536000, immutable` | Long-term immutable caching for fingerprinted assets and media |

Supported policy presets: `no-cache`, `revalidate`, `public`, `immutable`, `no-store`, and `custom`.

---

## 4. Analytics & AI (`analytics`, `analytics-insights`, `ai-summary`)

### Overview Dashboard (`analytics`)

- The Admin home page displays **Total PV**, **Published / Total Entries**, **Pending Comments**, and **Pending Friends**.
- **Top Entries**: Click any published entry title to open the live post in a new tab, or click the edit action (or draft title) to jump straight to `/entries/:id`.
- Unique Visitors (UV) are estimated using privacy-first **HyperLogLog** sketches without third-party tracking scripts.

### Analytics Insights (`analytics-insights`)

- Open **Admin → Insights** (`/admin/insights`) for time-series stacked charts of visits and comments across custom date ranges.
- Historical metrics are automatically compacted into tiered rollups via Cron to keep D1 storage lean.

### AI Summary & Batch Translation (`ai-summary`, `entries`)

- **AI Provider Setup**: In **Site Settings → AI**, use Cloudflare Workers AI (auto-detected via the `AI` binding, with configurable model) or override with any OpenAI-compatible `API URL`, `Model`, and `API Key`.
- **Auto-Summarize (`ai-summary`)**: Bundled by default but **disabled** at runtime. Enable `ai-summary` in **Admin → Modules** and toggle `autoSummarizeOnPublish` in its plugin config to automatically enqueue summaries on publish.
- **Entry & Batch Translation**: Translate individual missing locales in the entry editor, or select multiple entries in **Entries** and run **Batch Translate** with live progress tracking via `TASK_QUEUE`.

---

## 5. Auth, Backup, Automation & Region Migration (`auth`, `importer`, `mcp`, `db-migrator`)

### Users, GitHub OAuth & API Tokens (`auth`)

- **Users (`/admin/users`)**: Manage accounts and roles (`admin`, `author`, `member`).
- **GitHub OAuth**: Enable GitHub login in **Site Settings → OAuth** with your `Client ID` and `Client Secret`.
- **API Tokens (`/admin/tokens`)**: Issue personal access tokens (`rin_pat_*`) for REST API automation and MCP clients. See [API Tokens & MCP Server](./api-and-mcp.md).

### Data Importer & Backup Restore (`importer`)

Open **Admin → Import** (`/admin/import`) to import or restore from three formats:

1. **Markdown**: Upload `.md` / `.markdown` / `.txt` files or paste Markdown text for a chosen locale.
2. **WordPress XML**: Upload or paste a WordPress WXR `.xml` export.
3. **Rin Archive (`.zip`)**: Restore entries, moments, friends, and comments selectively from a Rin v0 or Rin `.zip` backup.

### Connecting AI Agents (`mcp`)

- Rin exposes a Streamable HTTP MCP server at `/api/mcp`. Authenticate with `Authorization: Bearer rin_pat_...` in Claude Code, Cursor, or Windsurf to manage entries, moments, comments, friends, media, and analytics.

### Cross-Region D1 Migration (`db-migrator`)

- `db-migrator` is an opt-in official plugin (excluded from default builds). To move D1 to a closer region (such as `apac`), add `builtin:db-migrator` to `RIN_PLUGINS`, bind a second D1 database (e.g. `DB_TARGET`), and run batched schema + data migration at **Admin → Database Migrator** (`/admin/db-migrator`). See the [Deploy Guide](./deploy.md) for step-by-step instructions.
