# Categories

`categories` adds opt-in hierarchical article categories, nested category archive pages, a tree management screen in Admin, and single-category assignment in the post editor. It ships disabled by default (`defaultEnabled: false`) so minimal blogs stay uncluttered until toggled on under **Admin → Modules**.

## Architecture Overview

1. **Opt-in & Non-invasive Integration**: When disabled, no `categories` table is created and no extra UI appears in Admin or public navigation. When enabled, it runs its isolated D1 migration and hooks into `entries` via `entry:write-batch`, `entry:hydrate-batch-plan`, `entries:filter`, `public:entries-contributors`, `public:entry-contributors`, and `sitemap:urls`.
2. **Tree Aggregation & Cycle Protection**:
   - Public and admin endpoints return both a tree-ordered flat list (`items`) and nested hierarchy (`tree`) with recursively aggregated post counts across descendants.
   - Updating a category's parent runs ancestor cycle detection (`400`) to prevent self-referencing or descendant loops. Deleting a category clears `entries.category_id` and reparents direct children to the deleted node's `parent_id` inside a single D1 batch.
3. **Static Page Cache & Sitemap Integration**: Registers the `/categories` nav item, `/categories` and `/categories/:slug` SSR pages, and participates automatically in `sitemap.xml` and R2 static mirror rebuild plans.

## Manifest & Capabilities

| Manifest Field | Value |
| :--- | :--- |
| `id` | `categories` |
| `defaultEnabled` / `locked` | `false` / `false` |
| `ownedTables` | `["categories"]` |
| Entrypoints | `server: ./src/server.ts`, `ssr: ./src/ssr.tsx`, `admin: ./src/admin.ts`, `migrations: ./src/migrations.ts` |
| `serverCapabilities.routes` | `["/v1/categories", "/v1/admin/categories"]` |
| `serverCapabilities.publicReadRoutes` | `["/v1/categories"]` |
| `serverCapabilities.events` | `["entry:write-batch", "entry:hydrate-batch-plan", "public:entries-contributors", "public:entry-contributors", "entries:filter", "sitemap:urls"]` |

## HTTP API

| Method | Path | Auth / Permission | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/categories` | Public | Returns `{ items, tree }` with recursively aggregated published listed post counts; accepts optional `?locale=` |
| `GET` | `/api/v1/categories/:slug` | Public | Returns `{ category, ancestors, children, items, total }` with paginated posts across the category and all descendant subcategories |
| `GET` | `/api/v1/admin/categories` | `entries:manage:own` or `entries:manage:any` | Lists categories in flat + tree shape for Admin management and the post editor selector |
| `POST` | `/api/v1/admin/categories` | `entries:manage:any` | Creates a category (validates slug & parent ID, triggers full cache scope) |
| `PUT` | `/api/v1/admin/categories/:id` | `entries:manage:any` | Updates category fields or parent (rejects cycles with `400`, triggers full cache scope) |
| `DELETE` | `/api/v1/admin/categories/:id` | `entries:manage:any` | Deletes a category, unassigns linked entries, and reparents direct children to its parent |

## Database Tables & Migrations

Migration file: `src/migrations.ts` (`0001_init_categories.sql`). Creates the `categories` table with `parent_id` and `sort_order` indexes, and adds a nullable `category_id` column and `entries_category_idx` index to `entries`.

## SSR Pages & Theme Contract

- **Nav item**: `/categories` (`order: 12`, label key `nav.categories`).
- **SSR pages**:
  - `categories-index` (`/categories`): delegates to `theme.pages.Categories` with a `theme.Layout` fallback.
  - `category-detail` (`/categories/:slug` and `/categories/:slug/page/:page`): passes `ancestors`, direct `children`, and paginated `entries` to `theme.pages.CategoryDetail` with a fallback layout.
