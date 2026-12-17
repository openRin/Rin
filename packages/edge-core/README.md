# @openrin/edge-core

Zero-business-logic Cloudflare Workers empty-shell micro-kernel.

Provides:
- **Technical Drivers** (`@openrin/edge-core/drivers`): D1 (`EdgeD1Driver` with session bookmarks), per-plugin KV, and table ownership tracking.
- **Dual-Mode `<cf-live>`** (`@openrin/edge-core/live`): Mode A Server Fragments (`POST /_live/batch` & `GET /_live/f`) + Mode B Client Islands + ~1KB boot script (`/_live/boot.js`).
- **Declarative Resource Runtime** (`@openrin/edge-core/resources`): `resources.register` REST + UI manifest runtime with D1 table ownership & SQL-injection safety.
