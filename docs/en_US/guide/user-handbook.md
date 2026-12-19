# User Handbook

This handbook is written for site owners and authors using Rin day to day, organized around real publishing and site-management workflows.

## Publishing & Delivery Flow

In Rin, publishing posts, running background summaries or translations, and updating the static page cache all run asynchronously in the background queue so saving in the admin panel stays instant:

```mermaid
flowchart LR
  Author["Publish or update in Admin"] --> D1["Write to D1 and update search index"]
  D1 --> Queue["Enqueue background job"]
  Queue --> Mirror["Incrementally render static HTML to R2"]
  Queue --> AI["Run async summary or translation"]
  Reader["Reader opens public page"] --> CDN["Served directly from CDN and R2"]
```

---

## Content & Media

### Posts

- **Unified Post List**: View, batch-manage, or create posts under **Admin → Posts** (any legacy standalone pages remain visible and editable here while keeping their original URLs).
- **About & Featured Links**: To add an About link or similar destination, write a regular post (optionally unchecking public feed listing) and pin its link in **Site Settings → Navigation Menu**.
- **Markdown Writing**: Built-in support for GitHub-flavored Markdown, code highlighting, five callout styles, math formulas, Mermaid diagrams, fullscreen table viewing (loaded lazily on read), and safe inline HTML/CSS blocks; uploading or pasting raster images automatically embeds BlurHash placeholders for smooth loading.
- **Quick Post Actions**: Signed-in admins automatically see inline **Edit** and **Pin / Unpin** controls in the article meta bar on public post pages, with zero extra requests or overhead for anonymous visitors.
- **Multilingual Content**: Switch active locales in the editor tab bar to maintain localized titles, summaries, and bodies for the same post.
- **Unified Image Cropper & Cover**: Use the built-in image uploader to upload files, import by URL, and crop cover images to ratio before saving directly to the media library.
- **Post Password Protection**: Set, change, or remove an access password and optional hint for any post in **Post Settings**. Protected posts withhold body HTML, summaries, table of contents, and AI summaries from public HTML, feeds, and search results; readers unlock content in place (persisted for the current tab), while signed-in admins and post authors auto-unlock seamlessly.
- **Revision History & Lossless Restore**: Enable the optional **Post Revisions** module under **Admin → Modules** (disabled by default with zero overhead). Once enabled, every content edit automatically keeps up to 20 snapshots per language; click **Revisions** in the post editor toolbar to view line diffs against the current draft, preview snapshots, or restore losslessly (the current version is backed up automatically before restoring).

### Tags

- Use the interactive tag picker in post settings to select existing site tags from a searchable dropdown (with post counts) or type a new tag name and press Enter or comma to create it as a removable chip. Published tags automatically generate public tag directories and archive pages, and are included in the sitemap.

### Categories

- **Opt-In Module**: Hierarchical categories are disabled by default to keep minimal blogs clean; enable the Categories module under **Admin → Modules** whenever you need structured navigation.
- **Nested Category Tree**: Once enabled, manage multi-level parent/child categories under **Admin → Categories** with custom slugs, descriptions, and sort order. Deleting a category safely unassigns its posts and promotes any child categories up one level.
- **Post Assignment & Archive Pages**: Assign a single category in post settings to display category badges on feed cards and post headers. Public category pages include breadcrumbs, direct subcategory links, and aggregated listings covering all descendant subcategories, and are automatically included in the sitemap and static page cache.

### Media Library & Storage

- **Media Library**: Manage post images, site avatars, favicons, and localized friend avatars under **Admin → Media**.
- **Signed Direct Uploads**: Supports raster images up to 20 MB each (512 KB for SVG). With R2 or S3-compatible object storage configured, images upload directly via signed URLs without proxying large payloads through the Worker, and optimized variants are generated automatically.
- **BlurHash Placeholders**: Raster uploads automatically compute and store BlurHash strings in the browser for feed cover cards, post images, and moment photos. You can toggle placeholders globally under **Site Settings → General** (`site.blurhash_enabled`), and click **Backfill BlurHash** in the media library to populate existing images client-side with zero Worker CPU cost.
- **Rewrite Existing Media URLs**: After changing your public media domain, trigger a background rewrite job in storage settings to update existing post bodies, covers, and avatars in bulk.
- **Unused Media Cleanup**: Filter by **Unused** to inspect unreferenced files and remove them with one click to reclaim storage.

---

## Community & Discovery

### Moments

- In **Admin → Moments**, creating or editing a moment opens the full Markdown editor with direct image upload and paste, live split preview, multilingual tabs, and AI auto-translation—ideal for quick thoughts, status updates, and photo notes.

### Comments & Moderation

- **Moderation**: Review, approve, reject, or delete comments globally or per post under **Admin → Comments**.
- **Comment Cooldown**: Configure the minimum interval between comments from the same visitor under **Site Settings → Comments** (default **20 seconds**, range `0`–`3600`, set `0` to disable; administrators are exempt) to prevent accidental double-submits and spam bursts.
- **Pre-Moderation**: Enable **Require approval for comments** under **Site Settings → Comments** so new comments wait for review before appearing publicly; visitors immediately see a local preview marked **Pending review** in their own browser until approved.
- **Reader Email Notices**: Independently toggle **Email commenters when they receive a reply** and **Email commenters when their pending comment is approved** under **Site Settings → Comments** (both enabled by default). With any email notification channel active, commenters receive direct email updates with `#comment-<id>` links while self-replies and duplicate admin notices are automatically skipped.
- **Guest Avatars (Gravatar)**: **Show Gravatar avatars for guest comments** is enabled by default under **Site Settings → Comments**. Rin computes the MD5 email hash server-side so raw visitor emails are never exposed publicly. You can also set a custom `https://` **Gravatar mirror base URL** (such as `https://cravatar.cn/avatar/` or `https://weavatar.com/avatar/`).
- **Bot Protection**: Configure Cloudflare Turnstile keys under **Site Settings → Moderation** to protect both public comment forms and friend-link applications.

### Friend Links

- **Admin Management**: Add, edit, review, and reorder friend links via drag-and-drop under **Admin → Friends**.
- **Avatar Localization & Compression**: Downloading external avatars into the media library automatically scales raster images down to `128×128` WebP when Cloudflare Images is bound (preserving animation, skipping SVG/ICO) without generating redundant multi-size variants. Click **Compress Avatars** in the top toolbar to batch re-compress existing oversized local avatars (falling back to browser Canvas compression when Images is not bound).
- **Self-Service Applications**: Visitors can submit their site on the public friends page with cropped avatars and Turnstile verification, or enable **Auto-accept** in settings.
- **Scheduled Health Checks**: When a Cron trigger is configured, Rin periodically checks friend-link availability.

### Site Search

- Built-in full-text search keeps multilingual indexes automatically updated on every post create, update, or delete, powering instant search on the public search page.

---

## Appearance, Notifications & Caching

### Themes & Appearance

- Open **Admin → Themes** to switch between installed themes, disable non-active themes, or customize theme-specific appearance options with instant preview.

### Site Settings

- **Quick Admin Entry URLs**: Complete first-time initialization at `https://blog.example.com/admin/setup`, and jump straight to `/admin/settings` (Site Settings), `/admin/tokens` (Access Tokens), or `/admin/modules` (Modules & Updates) for day-to-day administration.
- **General Info**: Configure site name, description, and custom footer content (supports Markdown or raw HTML/CSS with a sandboxed live preview that auto-resizes and follows the active color mode).
- **Custom `<head>` HTML**: Admin-only setting under **Site Settings → Site Information** (up to 64 KB) that injects raw HTML verbatim into every public page's `<head>`, useful for search engine verification `<meta>` tags, analytics scripts, and custom fonts or CSS.
- **Navigation Menu**: Reorder, hide, or rename header links under **Site Settings → Navigation Menu**, or add custom internal paths and external links with optional icons (via the built-in Iconify icon picker, custom SVG, or image URL) and an optional active-state icon, plus icon-only desktop mode, hover tooltips, localized labels, and open-in-new-tab.
- **Site Avatar & Favicon**: Crop a circular site avatar and rounded WebP favicon, or reuse the admin avatar as a starting point.
- **Localization & Reading**: Set default locale, enabled locales, posts per page, and whether untranslated posts appear in secondary-locale lists.
- **Post Permalink Format**: Under **Site Settings → Display & Reading**, choose from 5 preset URL structures (`/post/:slug`, `/posts/:slug`, `/post/:year/:month/:slug`, `/:year/:month/:slug`, or `/post/:id`). Switching formats automatically 301-redirects previous preset URLs to the active format while preserving query parameters.
- **CORS Allowlist**: Configure allowed external origins for public API requests.

### Feeds & Sitemap

Public feeds and SEO endpoints are generated automatically for feed readers and search engines:

- **Default-locale feeds**: `https://blog.example.com/rss.xml`, `https://blog.example.com/atom.xml`, and `https://blog.example.com/feed.json`
- **Localized feeds**: Prefix with an enabled locale, for example `https://blog.example.com/en/rss.xml`
- **Sitemap & crawler rules**: `https://blog.example.com/sitemap.xml` and `https://blog.example.com/robots.txt`

### Notification Center

- Open **Admin → Notifications** to manage multiple notification channels and recipients across **Webhook**, **Resend Email**, and **Cloudflare Email Sending**.
- Each channel supports event filtering, custom message templates, multiple target addresses, and one-click test delivery.

The table below summarizes every site-owner notification and reader email trigger rule:

| Event / Scenario | Owner Channels | Reader Email | Notes |
| :--- | :--- | :--- | :--- |
| Visitor posts a top-level comment (published or pending review) | Triggered | None | Delivered to enabled owner channels subscribed to all events or comment events |
| Visitor replies to another visitor's comment | Triggered | Reply email to parent visitor | Sent when the reply is published, **Email readers when their comment receives a reply** is enabled, and the parent visitor provided an email; pending replies notify the parent visitor once approved |
| Visitor replies to an admin's comment | Triggered (once) | No duplicate reply email | The admin receives 1 owner notification and is skipped from duplicate reader reply emails |
| Admin posts or replies to a comment | Silent (no self-alert) | Reply email to replied visitor | Admin self-actions never trigger owner alerts; if replying to a visitor with an email and reply emails are enabled, the visitor receives a reply email |
| Admin approves a pending comment | Silent | Approval email to author + reply email to parent visitor (if a reply) | Controlled by **Email readers when a pending comment is approved** and **Email readers when their comment receives a reply**, sent when recipient emails are present |
| Friend link application submitted | Triggered | None | Delivered to owner channels subscribed to all events or friend-application events |
| New post or page published | Silent by default | None | Excluded even when a channel subscribes to **All events**; opt in per channel by explicitly selecting **Entry Published** |

- **Deduplication & Anti-Spam Rules**:
  - **Self-reply skip**: No reply email is sent when the replier and parent commenter share the same email address or logged-in account.
  - **Admin email deduplication**: Reader reply emails are skipped when the target address belongs to an admin or configured owner email recipient so owners never receive double notifications.
  - **Resend idempotency**: Reader notification emails sent via Resend include an `Idempotency-Key` header to prevent duplicate deliveries on queue retries.
  - **Where to configure**: Manage owner channels and subscribed events under **Admin → Notifications**; toggle reader reply and approval emails under **Site Settings → Comments** (both enabled by default; requires at least one active email channel).

#### Cloudflare Email Notification Setup

To deliver notification emails with Cloudflare Email Sending (zero API keys needed when using a Worker binding):

1. **Onboard your sending domain & verify destinations**: In the Cloudflare Dashboard open **Email → Email Sending** and onboard your sending domain. On the Workers Free plan, also add and verify your admin inbox under **Destination addresses** (Free plans can only send to verified destination addresses; sending to arbitrary visitor emails requires Workers Paid or pairing with Resend).
2. **Attach a Send email binding (recommended)**: Open your Worker in the Cloudflare Dashboard → **Settings → Bindings**, add a **Send email** binding (`EMAIL` recommended, though any custom binding name is auto-discovered by Rin), or add it to `wrangler.jsonc`:

   ```jsonc
   {
     "send_email": [{ "name": "EMAIL" }]
   }
   ```

   After deploying, create a **Cloudflare Email** channel under **Admin → Notifications** and verify its runtime badge shows `send_email (<bindingName>)`. Fill in your onboarded sender address and recipient list, then click **Test**. Any domain or plan restriction error surfaces its Cloudflare error code directly (for example `E_RECIPIENT_PLAN_RESTRICTED`).
3. **REST API fallback (optional)**: If you do not attach a Worker binding, enter your **Cloudflare Account ID** and an API Token with `Email Sending: Edit` permission.
4. **Recommended Free-Tier Hybrid Setup (Cloudflare for owner, Resend for visitors)**:
   - Channel 1: **Cloudflare Email** subscribed to **All events** with your verified admin email (free and does not consume Resend quota).
   - Channel 2: **Resend Email** with **all admin events unchecked** and an empty recipient list.
   - Owner alerts go solely through Cloudflare, while reply and approval emails to arbitrary visitors automatically route through Resend (and automatically fall back to Resend even if Cloudflare hits `E_RECIPIENT_PLAN_RESTRICTED`).

- **Cloudflare Email Sending Setup**:
  1. **Onboard Your Domain**: Ensure your sending domain uses Cloudflare DNS. In the Cloudflare Dashboard, go to **Compute (Workers) → Email Service → Email Sending**, select **Onboard Domain**, and wait for the auto-added MX, SPF, DKIM, and DMARC DNS records to verify.
  2. **Plan & Recipient Limits**:
     - **Workers Free**: Outbound email is free but **restricted to Verified Destination Addresses** registered on your Cloudflare account (**Email → Email Routing → Destination addresses**). Sending to unverified external visitor emails fails on the Free plan, making it ideal for **owner/admin alerts**.
     - **Workers Paid**: Allows sending to **any** external recipient (includes 3,000 outbound emails/month; sends to verified destination addresses remain free).
  3. **Connect in Rin (Admin → Notifications → Add Cloudflare Email Channel)**:
     - **Option A — Native `send_email` Binding (Recommended, no API Token needed)**: Declare a `send_email` binding in `wrangler.jsonc` (keep `destination_address` when locking to a verified admin inbox; omit it on Workers Paid when sending to external recipients) and redeploy:
       ```jsonc
       {
         "send_email": [
           {
             "name": "EMAIL",
             "destination_address": "admin@example.com"
           }
         ]
       }
       ```
       After deploying, open **Admin → Notifications**, choose **Cloudflare Email** (verify the status badge shows `send_email (EMAIL)`), enter a **From Email** on your onboarded domain (for example `noreply@yourdomain.com`) and **Recipient Emails**, leave **Account ID** and **API Token** blank, save, and click **Test**.
     - **Option B — REST API Fallback (No `wrangler.jsonc` changes)**: In Cloudflare Dashboard → **My Profile → API Tokens**, create a token with **Account → Email Sending → Edit** permission and copy your **Account ID** from the dashboard overview. In **Admin → Notifications**, create a **Cloudflare Email** channel, fill **From Email**, **Recipient Emails**, **Cloudflare Account ID**, and **Cloudflare API Token**, save, and click **Test**.
  4. **Split Setup (Cloudflare for Admin Alerts + Resend for Reader Emails)**: To keep admin alerts on free Cloudflare Email while sending reply/approval emails to visitors via Resend, subscribe your **Cloudflare Email** channel to **All events** (or admin events like comments and friend applications) with your verified admin address. Then add a **Resend Email** channel, **uncheck All events**, select only **Test Notification** (so Resend does not duplicate owner alerts), expand **Custom Templates**, select **Comment Replied** and **Comment Approved** (click **Load default template** or customize), and save. Rin automatically routes reader emails to the Resend channel that defines their templates while keeping all admin alerts on Cloudflare Email.

### Static Page Cache & Cache Policy

- **Incremental Auto-Update vs Manual Full Refresh**: With Static Page Cache enabled, public pages are pre-rendered as static HTML in Cloudflare R2 for static-site speed with near-zero Worker CPU and D1 reads. Single-post publishes, edits, comments, moments, and friend-link updates refresh incrementally in the background. Site-wide changes—such as switching themes, updating site settings, toggling modules, or changing cache rules—mark the cache as needing refresh instead of rebuilding on every click.
- **Batch Changes, Refresh Once**: Make all your theme and configuration adjustments first, then click **Refresh Static Cache** once in the bottom-right prompt.
- **Cache Policy Tuning**: In the **Cache Policy** section on the same **Site Settings → Static Page Cache** page, configure response caching rules per resource group:

| Resource Group | Default Policy | Notes |
| :--- | :--- | :--- |
| HTML Pages | Revalidate every request | Serves from R2 while keeping newly published content fresh without max-age |
| Feeds & Sitemap | Short public TTL | Allows 5–10 minute edge and browser caching for feed readers |
| Static Media | Immutable long-term cache | Strong caching for fingerprinted assets and uploaded media |

---

## Analytics & AI Tools

### Dashboard & Visits

- The dashboard displays site-wide total views, published/total post counts, pending comments, and pending friend links.
- **Top Entries**: Click published posts to open them publicly in a new tab, or click drafts/archived entries to jump straight to editing.
- Unique visitors are estimated with privacy-friendly HyperLogLog counting without third-party scripts.

### Analytics Charts

- Open **Admin → Insights** to view stacked time-series charts for visits and comments with automatic tiered compaction.

### AI Summary & Translation

- **Provider Setup**: Choose Cloudflare Workers AI or an OpenAI-compatible API endpoint under **Site Settings → AI**.
- **Auto Summaries**: Enable the AI Summary module under **Admin → Modules** and turn on auto-summarize on publish to generate summaries asynchronously.
- **Single & Batch Translation**: Translate missing languages inside the post editor, or select multiple posts in the list view for **Batch Translate** with live progress.

---

## Accounts, Plugins & Migration

### Users & Access Tokens

- **User Management**: Manage members and roles under **Admin → Users**.
- **GitHub Login**: Configure GitHub OAuth credentials under **Site Settings** (`/admin/settings`) to enable social sign-in. When creating your GitHub OAuth App, set:
  - **Homepage URL**: `https://blog.example.com`
  - **Authorization callback URL**: `https://blog.example.com/api/v1/auth/oauth/github/callback`
- **Access Tokens**: Issue personal access tokens under **Admin → Tokens** (`/admin/tokens`) for API calls and AI clients.

### Modules & Plugins

- Open **Admin → Modules** (`/admin/modules`) to browse **Built-in**, **Community**, and **Deploy & Updates** across three tabs, search by keyword, and toggle features on or off.
- In the **Deploy & Updates** tab, connect your repository via the guided two-step GitHub App setup to switch release channels, add or remove external plugins and themes, and trigger automated deployments directly from the admin panel.

### Import & Backup

Under **Admin → Import**, Rin supports three migration paths:

1. **Markdown Files**: Upload or paste `.md` files into a target locale.
2. **WordPress XML**: Import standard WordPress WXR exports.
3. **Rin Archive**: Restore a full `.zip` backup from v0 or a current Rin site, selectively importing posts, moments, friends, and comments.

### AI Clients & MCP

- Rin provides a built-in Streamable HTTP MCP endpoint so AI coding and writing tools can read/write posts, manage moments, moderate comments, and inspect stats using a personal access token. See [API & MCP](./api-and-mcp.md).

### Cross-Region Database Migration

- If your database was originally created in a distant region, install the standalone official database migrator plugin, bind a second target database, and run a batched queue migration under **Admin → Database Migration**. See the [Deploy Guide](./deploy.md).
