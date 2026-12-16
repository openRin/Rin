# @openrin/edge-core

Zero-business-logic Cloudflare Workers empty-shell micro-kernel.

Provides:
- **5 Technical Drivers**: D1 (`EdgeD1Driver`), Blob/R2 (`EdgeBlobDriver`), Tasks/Queue (`EdgeTasksDriver`), Assets (`EdgeAssetsDriver`), and Static/PoP Cache.
- **Tag-Based Static Engine** (`@openrin/edge-core/static`): 0-SQL PoP Edge Cache + optional R2 incremental mirror with `static_pages`, `static_tag_index`, and coalesced `static_revalidation_queue`.
- **Dual-Mode `<cf-live>`** (`@openrin/edge-core/live`): Mode A Server Fragments (`POST /_live/batch` & `GET /_live/f`) + Mode B Client Islands + ~1KB boot script (`/_live/boot.js`).
- **Declarative Resource Runtime** (`@openrin/edge-core/resources`): `admin.registerResource` REST + UI manifest runtime with D1 table ownership & SQL-injection safety.
- **Empty-Shell Worker** (`@openrin/edge-core/worker`): `createEdgeApp` & `createEdgeWorker` (`fetch`, `scheduled`, `queue`).
