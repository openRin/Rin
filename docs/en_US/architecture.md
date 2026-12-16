# Architecture

Rin runs on Cloudflare Workers and D1. A small runtime layer handles Cloudflare primitives, while posts, comments, search, media, and themes are all mounted as plugins on top of it.

## Repository Layout

The workspace is organized into four layers:

- Foundation packages: `@openrin/contracts`, `@openrin/i18n`, `@openrin/markdown`, `@openrin/db`, and `@openrin/ui` provide validation schemas, translations, Markdown rendering and sanitization, database helpers, and Vue 3 UI components.
- Plugin and edge layer: `@openrin/plugin-kernel` manages plugin lifecycles and dependency injection, and `@openrin/edge-core` wraps Cloudflare D1, R2, background tasks, page caching, and live fragments.
- Blog domain and themes: `@openrin/core` and `@openrin/server` implement the blog services and built-in plugins; `@openrin/theme-sdk` and `@openrin/theme-classic` handle server rendering and the default theme.
- Applications: `apps/web` is the Cloudflare Worker entrypoint and lightweight frontend scripts; `apps/admin` is the Vue 3 admin console served under `/admin/`.

Community themes (such as [Shiue](https://github.com/openRin/theme-shiue)) and plugins live in their own repositories and are bundled in at build time via `RIN_PLUGINS`.

## How Requests Are Handled

1. Static files (`/assets/*`, `/fonts/*`, `/admin/`) are served directly by Cloudflare Static Assets without invoking the Worker.
2. Public pages (post HTML, feeds, and `/sitemap.xml`) are served from the edge cache and automatically invalidated when content changes. If the [R2 Write-Through Mirror](./r2-mirror.md) is enabled, public reads go directly through CDN and R2 instead.
3. Small dynamic parts inside a static page (such as view counts) load on demand through `/_live/boot.js`, `/_live/batch`, and `/_live/f`.
4. `/api/*` and admin actions route to the server plugins; when a public page misses the cache, the server loads the renderer and active theme to build the HTML.

Reading pages without interactive widgets ship without module scripts.

## Database and Optional Bindings

Rin only requires a single D1 database to run. When D1 read replication is enabled, reads go to the nearest replica while writes carry a short session bookmark so newly saved edits appear right away.

If you bind extra Cloudflare services in the Dashboard—such as R2 (`MEDIA_BUCKET`), Workers AI (`AI`), Queues (`TASK_QUEUE`), Images (`IMAGES`), Rate Limiter, or Analytics Engine—Rin detects and uses them automatically at runtime. When they are not bound, Rin falls back cleanly without breaking core features.
