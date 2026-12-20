# Categories

`categories` adds optional multi-level hierarchical article categories, category archive pages, and a tree manager in Admin.

**Plugin ID**: `categories` · **Default**: Disabled (opt-in) · **Admin Entry**: Categories · **Optional Bindings**: None

- **Nested tree & recursive counts**: Returns both a flat ordered list and a nested tree with recursive published post counts across descendants.
- **Cycle guard & safe delete**: Prevents assigning a descendant as parent (`400`); deleting a category unlinks its posts and promotes direct children up one level.
- **Native theme support**: **Rin Classic** ships native `Categories` and `CategoryDetail` templates; other themes fall back to `theme.Layout`.
- **Ecosystem integration**: Automatically registers routes in `sitemap.xml` and Static Page Cache sync plans.


## Screenshots

![Public /archive browsing view](/screenshots/plugin-categories-public.webp)

## Enable & Use

1. Go to **Admin → Modules** and enable **Categories (`categories`)**.
2. Open **Admin → Categories** to create root or nested categories and adjust `sort_order`.
3. Assign a category from the entry settings dialog while editing any post.
4. Public navigation automatically exposes `/categories` and paginated `/categories/:slug` (`/page/:page`) archives.

<details>
<summary>Developer Reference (API, Migrations & SSR Contract)</summary>

### Capabilities & Entrypoints

- Entrypoints: `server: ./src/server.ts`, `ssr: ./src/ssr.tsx`, `admin: ./src/admin.ts`, `migrations: ./src/migrations.ts`
- `ownedTables`: `["categories"]`
- Events: `entry:write-batch`, `entry:hydrate-batch-plan`, `public:entries-contributors`, `public:entry-contributors`, `entries:filter`, `sitemap:urls`

### HTTP API

| Method | Path | Auth / Permission | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/categories` | Public | Returns `{ items, tree }` with recursive counts; optional `?locale=` |
| `GET` | `/api/v1/categories/:slug` | Public | Returns `{ category, ancestors, children, items, total }` across descendants |
| `GET` | `/api/v1/admin/categories` | `entries:manage:own` / `any` | Admin tree list and editor selector |
| `POST` | `/api/v1/admin/categories` | `entries:manage:any` | Create category and bump cache epoch |
| `PUT` | `/api/v1/admin/categories/:id` | `entries:manage:any` | Update metadata or parent (with cycle detection) |
| `DELETE` | `/api/v1/admin/categories/:id` | `entries:manage:any` | Delete category, unlink entries, promote children |

### Migrations (`src/migrations.ts`)

- `0001_init_categories.sql`: Creates `categories` with parent/sort indexes and adds nullable `category_id` on `entries`.
- `0002_category_perf_indexes.sql`: Replaces `entries_category_idx` with two partial indexes:
  - `entries_category_public_feed_idx`: `(type, category_id, pinned DESC, pinned_at DESC, published_at DESC, id DESC) WHERE category_id IS NOT NULL AND status = 'published' AND listed = 1`
  - `entries_category_lookup_idx`: `(category_id, type) WHERE category_id IS NOT NULL`

### SSR & Theme Contract

- Nav item: `/categories` (`order: 12`, key `nav.categories`).
- Pages: `categories-index` (`/categories`) calls `theme.pages.Categories`; `category-detail` (`/categories/:slug` and `/categories/:slug/page/:page`) supplies `ancestors`, `children`, and paginated posts to `theme.pages.CategoryDetail` (implemented natively in **Rin Classic**).

</details>
