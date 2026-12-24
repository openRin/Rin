# User Handbook

This handbook is written for site owners and authors using Rin day to day, organized around real publishing and site-management workflows.

**Quick jump**: [Writing & Media](#writing-media) · [Comments & Interaction](#comments-interaction) · [Appearance & Notifications](#appearance-notifications) · [Stats, AI & Backup](#stats-ai-backup)

## Publishing & Delivery Flow

In Rin, publishing posts, running background summaries or translations, and updating the static page cache all run asynchronously in the background queue so saving in Admin stays instant:

```mermaid
flowchart LR
  Author["Publish or update in Admin"] --> D1["Write to D1 and update search index"]
  D1 --> Queue["Enqueue background job"]
  Queue --> Mirror["Incrementally render static HTML to R2"]
  Queue --> AI["Run async summary or translation"]
  Reader["Reader opens public page"] --> CDN["Served directly from CDN and R2"]
```

---

## Writing & Media

### Posts

- **Unified Post List**: View, sort by recently updated (default), created date, or published date (pinned entries always stay first), batch-manage, or create posts under **Admin → Posts** (legacy standalone pages stay editable here while keeping their original URLs).
- **About & Featured Links**: Create a regular post (optionally unchecking public feed listing) and pin it in **Site Settings → Navigation Menu**.
- **Markdown Writing**:
  - Supports syntax highlighting, five callout styles, math formulas, Mermaid diagrams, fullscreen tables, safe inline HTML/CSS blocks, and interactive ` ```html live ` widgets—scripts load lazily only when needed.
  - Uploading or pasting raster images automatically attaches BlurHash placeholders for smooth loading.
- **Interactive Widgets (` ```html live `)**:
  - Write self-contained HTML/CSS/JS diagrams or simulators inside ```` ```html live title="Title" height="320" ```` fences (plain ```` ```html ```` stays a syntax-highlighted code block).
  - Widgets blend seamlessly into prose with no toolbar chrome; providing `title` renders a subtle `<figcaption>` below, and `ResizeObserver` auto-sizes height (`48`–`2400px`).
  - The host forwards theme state and design tokens (`--rin-bg`, `--rin-surface`, `--rin-surface-muted`, `--rin-border`, `--rin-text`, `--rin-text-muted`, `--rin-accent`, `--rin-font-sans`, `--rin-font-mono`) and exposes `window.rin` (`theme`, `onThemeChange(cb)`, `resize()`).
  - Security boundary: runs inside an opaque-origin `sandbox="allow-scripts"` iframe without `allow-same-origin` (network/CDN access inside the sandbox is unrestricted). Activated only in trusted author prose (posts and moments); untrusted inputs like comments degrade to regular HTML code blocks, and RSS/no-JS readers see a concise fallback line.
- **Raw HTML Mode (Admin only)**: For standalone full HTML/CSS/JS pages that cannot live inside a ` ```html live ` widget, site administrators can explicitly opt in per entry under **Entry Settings**, or batch-toggle it from the entries list multi-select bar under **More** (with a confirmation prompt when enabling and background recompilation). Default sanitization stays on for all other entries, imports, and comments; the editor preview runs in an isolated sandbox iframe without `allow-same-origin`, syndication feeds stay sanitized, and non-admins cannot enable, edit, or restore raw HTML entries.
- **Quick Post Actions**: Signed-in admins automatically see inline **Edit** and **Pin / Unpin** controls in the meta bar on public post pages, with zero overhead for anonymous visitors.
- **Multilingual Content**: Use the locale tabs in the editor toolbar to maintain localized titles, summaries, and bodies for the same post.
- **Publish Time & Scheduling**: Specify, edit, or clear a custom publish time in **Post Settings**. Leaving it blank uses the current time when publishing; setting a future timestamp hides the post from public pages until that time passes.
- **Image Cropper & Cover**: Use the built-in image picker in post settings to upload files, import by URL, and crop covers directly into the media library. If you prefer automatic covers, enable **Auto-use first content image as cover** under **Site Settings → Display & Reading** (disabled by default).
- **Post Password Protection**:
  - Set, change, or remove an access password and optional hint in **Post Settings**.
  - Protected posts omit body HTML, summaries, table of contents, and AI summaries from public HTML, feeds, and search results.
  - Readers unlock in place for the current tab; signed-in admins and authors auto-unlock seamlessly.
- **Revision History & Restore**:
  - Enable the optional **Post Revisions** module under **Admin → Modules** (disabled by default with zero overhead).
  - Keeps up to 20 snapshots per language on every edit; click **Revisions** in the editor toolbar to diff, preview, or restore losslessly (the current draft is backed up first).

![Split-pane Markdown editor with live preview](/screenshots/admin-editor.webp)

### Tags

- Pick existing tags from the searchable dropdown (with post counts) or type a new tag name and press Enter or comma to create it.
- Published tags automatically generate public tag directories and archive pages, and appear in the sitemap.

### Categories

- **Opt-In Module**: Hierarchical categories are disabled by default; enable them anytime under **Admin → Modules**.
- **Nested Category Tree**: Manage parent/child categories, slugs, descriptions, and sort order under **Admin → Categories**. Deleting a parent promotes children up one level and safely unassigns its posts.
- **Archive & Aggregation**: Assigning a category displays badges on cards and post headers. Parent category pages automatically aggregate descendant subcategories and sync to the sitemap and static cache.

### Media Library & Storage

- **Media Library**: Manage post images, site avatars, favicons, and localized friend avatars under **Admin → Media**.
- **Signed Direct Uploads**: Supports raster images up to 20 MB (512 KB for SVG). With object storage configured, files upload directly without proxying through the Worker, and optimized variants generate automatically.
- **BlurHash Placeholders**:
  - Raster uploads generate BlurHash placeholders client-side for feed covers, article images, and moment photos.
  - Toggle globally under **Site Settings → General**; click **Backfill BlurHash** in the media library to populate older images in the browser with zero Worker CPU cost.
- **Rewrite Existing Media URLs**: After changing your media domain, run a background rewrite job from storage settings to update existing posts, covers, and avatars in bulk.
- **Unused Media Cleanup**: Filter by **Unused** to inspect unreferenced files and clear them with one click.

![Admin Media Library with responsive variants](/screenshots/admin-media.webp)

---

## Comments & Interaction

### Moments

- In **Admin → Moments**, creating or editing opens the full Markdown editor with image upload/paste, live split preview, multilingual tabs, and AI auto-translation.
- The public site includes a dedicated multilingual timeline page.

### Comments & Moderation

- **Moderation**: Review, approve, reject, or delete comments globally or per post under **Admin → Comments**.
- **Comment Cooldown**: Set the minimum interval between visitor comments under **Site Settings → Comments** (default **20 seconds**, range `0`–`3600`, `0` to disable; admins are exempt).
- **Pre-Moderation**: Enable **Require approval for comments** so new comments wait in the moderation queue while showing a local **Pending review** preview in the visitor's browser.
- **Reader Email Notices**:
  - Independently toggle **Email commenters when they receive a reply** and **Email commenters when their pending comment is approved** under **Site Settings → Comments** (both enabled by default).
  - With any email channel active, readers receive direct email updates linking straight to the comment while self-replies and duplicate admin notices are skipped.
- **Guest Avatars (Gravatar)**:
  - Enabled by default using server-side email hashes so visitor emails are never exposed publicly.
  - Optionally set an `https://` **Gravatar mirror base URL** (such as `https://cravatar.cn/avatar/` or `https://weavatar.com/avatar/`).
- **Bot Protection**: Configure Cloudflare Turnstile keys under **Site Settings → Moderation** to protect both comments and friend-link applications.

### Friend Links

- **Admin Management**: Add, edit, review, and drag-and-drop reorder links under **Admin → Friends**.
- **Avatar Localization & Compression**:
  - External avatars downloaded into the media library scale down to `128×128` WebP when Cloudflare Images is bound (preserving animation, skipping SVG/ICO).
  - Click **Compress Avatars** to re-compress oversized existing avatars (falls back to browser Canvas when Images is not bound).
- **Self-Service Applications**: Visitors submit sites with cropped avatars and Turnstile verification on the public friends page; toggle **Auto-accept** if desired.
- **Scheduled Health Checks**: With a Cron trigger configured, Rin periodically checks friend-link availability.

### Site Search

- Built-in multilingual full-text search updates automatically whenever posts change, powering instant search on the public search page.

---

## Appearance & Notifications

### Themes & Appearance

- Open **Admin → Themes** to switch between installed themes, disable inactive ones, or customize theme appearance options with instant preview.

### Site Settings

- **Quick Admin URLs**: Setup `/admin/setup`, Site Settings `/admin/settings`, Access Tokens `/admin/tokens`, Modules & Updates `/admin/modules`.
- **General Info**: Set site name, description, and footer (supports Markdown or sandboxed live-preview HTML/CSS).
- **Custom `<head>` HTML**: Admin-only setting under **Site Settings → Site Information** (up to 64 KB) injected verbatim into every public `<head>` for verification meta tags, analytics scripts, or custom fonts/styles.
- **Separated Settings**: Core site settings and optional plugin settings live in separate sections so day-to-day adjustments stay focused and uncluttered.
- **Navigation Menu**:
  - Drag to reorder header links, hide or rename entries, and add internal paths or external URLs.
  - Drop one item onto another to create multi-level dropdown groups, and drag items below the fold divider to pin them under **More**; on narrower desktop viewports, overflowing trailing links auto-collapse into **More** as well.
  - Supports the built-in icon picker, custom SVG/image URLs (with active-state icons), icon-only mode, tooltips, localized labels, and open-in-new-tab.
- **Admin Menu**:
  - Under **Site Settings → Admin Menu**, drag to reorder the admin sidebar, hide rarely used items, or create collapsible folders for plugins (with default-collapsed state, active-route auto-expand, and one-click reset).
  - **Site Settings** stays locked visible to prevent lockouts; newly installed plugins are appended automatically.
- **Site Avatar & Favicon**: Crop a circular site avatar and rounded WebP favicon, or reuse the admin avatar as a base.
- **Localization & Reading**: Set default locale, enabled locales, posts per page, and whether untranslated posts appear in secondary-locale lists.
- **Post Permalink Format**: Choose from 5 presets under **Site Settings → Display & Reading** (`/post/:slug`, `/posts/:slug`, `/post/:year/:month/:slug`, `/:year/:month/:slug`, `/post/:id`). Switching automatically 301-redirects old preset URLs while keeping query parameters.
- **CORS Allowlist**: Configure allowed external origins for public API calls.

### Feeds & Sitemap

Generated automatically for readers and search engines:

- **Default-locale feeds**: `/rss.xml`, `/atom.xml`, `/feed.json`
- **Localized feeds**: Prefix with an enabled locale, e.g. `/en/rss.xml`
- **Sitemap & crawler rules**: `/sitemap.xml` and `/robots.txt`

### Notification Center

- Open **Admin → Notifications** to manage **Webhook**, **Resend Email**, and **Cloudflare Email Sending** channels.
- Configure event filters, target addresses, and custom templates per channel with one-click test delivery.

| Event / Scenario | Owner Channels | Reader Email | Notes |
| :--- | :--- | :--- | :--- |
| Visitor posts a top-level comment (published or pending) | Triggered | None | Sent to owner channels subscribed to all or comment events |
| Visitor replies to another visitor | Triggered | Reply email to parent visitor | Pending replies notify the parent visitor once approved |
| Visitor replies to an admin | Triggered (once) | No duplicate reply email | Skips duplicate reader email to the admin address |
| Admin posts or replies | Silent | Reply email to replied visitor | Never alerts owner channels; notifies visitor if email present |
| Admin approves a pending comment | Silent | Approval email + reply email (if a reply) | Controlled by reader email toggles in Comment settings |
| Friend link application submitted | Triggered | None | Sent to owner channels subscribed to all or friend events |
| New post or page published | Silent by default | None | Opt in explicitly via **Entry Published** on a channel |

- **Deduplication**: Automatically skips self-replies and admin email duplicates; Resend includes an idempotency key to prevent duplicate sends on queue retries.
- **Where to configure**: Manage owner channels under **Admin → Notifications** and reader email toggles under **Site Settings → Comments** (both enabled by default).

<details>
<summary>Cloudflare Email Notification Setup (Including Free-Tier Hybrid Setup)</summary>

Send notification emails with Cloudflare Email Sending—no third-party API keys needed when using a Worker binding:

1. **Onboard your sending domain & check plan limits**:
   - Ensure your domain uses Cloudflare DNS. Open **Email → Email Sending**, click **Onboard Domain**, and wait for the auto-added DNS records to verify.
   - **Workers Free**: Outbound email is free but restricted to **Verified Destination Addresses** (**Email → Email Routing → Destination addresses**), ideal for owner alerts.
   - **Workers Paid**: Sends to any external recipient (3,000 outbound emails/month included; verified addresses stay free).
2. **Connect in Rin (Admin → Notifications → Add Cloudflare Email Channel)**:
   - **Option A — Native `send_email` binding (Recommended, no API Token needed)**: Add a `send_email` binding in `wrangler.jsonc` (or in Cloudflare Dashboard → Worker → **Settings → Bindings**; `EMAIL` is recommended and any custom name is auto-discovered):

     ```jsonc
     {
       "send_email": [
         {
           "name": "EMAIL",
           "destination_address": "admin@example.com" // Lock for admin alerts on Free; omit on Paid for external recipients
         }
       ]
     }
     ```

     After deploying, create a **Cloudflare Email** channel under **Admin → Notifications** and verify its status badge reads `send_email (<bindingName>)`. Enter your onboarded sender and recipient addresses, leave **Account ID** and **API Token** blank, save, and click **Test**. Any domain or plan restriction surfaces the exact Cloudflare error code.
   - **Option B — REST API fallback (No config changes)**: Create an API Token with **Account → Email Sending → Edit** permission and enter both **Account ID** and **API Token** in the channel form, save, and click **Test**.
3. **Recommended Free-Tier Hybrid Setup (Cloudflare for owner, Resend for visitors)**:
   - **Channel 1 (Cloudflare Email)**: Subscribe to **All events** with your verified admin email so owner alerts stay free.
   - **Channel 2 (Resend Email)**: Uncheck admin events (optionally keep only **Test Notification**), and expand **Custom Templates** to load or customize **Comment Replied** and **Comment Approved** if desired.
   - Rin automatically routes visitor reply and approval emails to Resend—and falls back from Cloudflare to Resend automatically when a Free-plan recipient restriction occurs.

</details>

### Static Page Cache & Cache Policy

- With Static Page Cache enabled, individual post publishes, edits, comments, moments, and friend-link changes sync **incrementally**. Site-wide tweaks (themes, settings, modules) mark the cache as needing refresh—click **Refresh Static Cache** once in the bottom-right prompt when done.
- By default, HTML revalidates on each request to stay fresh, feeds use a short public TTL, and media/hashed assets use long-term immutable caching. See [Best Practices](./best-practices.md) for the recommended cache policy table.

---

## Stats, AI & Backup

### Dashboard & Visits

- Displays total views, published/total posts, pending comments, and pending friend links; click any top entry to view it live or jump straight to editing.
- Unique visitors are estimated with privacy-friendly HyperLogLog counting and zero third-party scripts.

### Analytics Charts

- Open **Admin → Insights** for stacked time-series visit and comment charts with automatic tiered compaction.

### AI Summary & Translation

- **Provider Setup**: Choose Cloudflare Workers AI or an OpenAI-compatible endpoint under **Site Settings → AI**.
- **Auto Summaries**: Enable AI Summary under **Admin → Modules** and turn on auto-summarize on publish to generate summaries asynchronously.
- **Single & Batch Translation**: Translate missing locales in the post editor or batch-translate selected posts from the list view with live progress.

### Users & Access Tokens

- **User Management**: Manage members and roles under **Admin → Users**.
- **Social Sign-In**: Configure GitHub OAuth or generic OIDC under **Site Settings** (GitHub callback URL: `https://blog.example.com/api/v1/auth/oauth/github/callback`).
- **Access Tokens**: Issue personal access tokens under **Admin → Tokens** (`/admin/tokens`) for REST API and AI client access.

### Modules & Plugins

- Open **Admin → Modules** (`/admin/modules`) to manage **Built-in**, **Community**, and **Deploy & Updates** across three tabs.
- Connect a GitHub App under **Deploy & Updates** to switch release channels, manage external plugins/themes, and trigger deploys directly from Admin.

### Import & Backup

Under **Admin → Import**, Rin supports three paths:

1. **Markdown Files**: Upload or paste `.md` files into a chosen locale.
2. **WordPress XML**: Import standard WordPress WXR exports.
3. **Rin Archive**: Export or restore full `.zip` backups with selective scopes for posts, moments, friends, and comments.

### AI Clients & MCP

- Rin ships a built-in Streamable HTTP MCP endpoint so AI assistants can manage posts, moments, comments, and stats with a personal access token. See [API & MCP](./api-and-mcp.md).

### Cross-Region Database Migration

- If your database was created in a distant region, install the standalone official migrator plugin and move schema and data safely via Queue. See the [Deploy Guide](./deploy.md).
