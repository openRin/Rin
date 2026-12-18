# D1 Region Migrator

`db-migrator` (`@openrin/plugin-db-migrator`) is an opt-in official Rin plugin for safely migrating an entire site schema and dataset between two Cloudflare D1 databases bound to the same Worker (for example, moving from `wnam` to `apac` or replacing an existing D1 instance). It introspects `sqlite_master`, topologically orders foreign keys and FTS5 virtual tables, copies rows in bounded chunks over Cloudflare Queue, and verifies row counts table by table.

## Architecture & Directory Layout

Source lives in `plugins/db-migrator/` (opt-in, not enabled in default deployments unless added to `rin.config.ts`):

```text
plugins/db-migrator/
├── rin-plugin.json
├── package.json
└── src/
    ├── server.ts                        # Server entry: /v1/admin/db-migrator routes & 3 Queue consumers
    ├── admin.ts                         # Admin entry: registers /db-migrator route & system nav item
    ├── server/
    │   ├── routes.ts                    # GET /status, POST /start, POST /cancel, DELETE /job
    │   ├── schema.ts                    # sqlite_master introspection, FK topo-sort, FTS5 shadow filtering & DDL normalization
    │   ├── engine.ts                    # Chunked row copying (copy-chunk) & row-count verification (verify)
    │   ├── engine-prepare.ts            # Chunked DDL drop/create execution (prepare)
    │   ├── engine-job.ts                # Distinct-DB probe, job state persistence & row-size estimation
    │   └── types.ts                     # Validation schema, task constants & DTOs
    └── admin/
        ├── DbMigratorPage.vue           # Migration wizard & binding selector
        ├── DbMigratorProgressCard.vue   # Phase progress bar & cancel/clear controls
        ├── DbMigratorTableList.vue      # Per-table source/target row counts & verification badges
        ├── use-db-migrator.ts           # Status polling & action composable
        └── api.ts                       # Admin API client
```

### Safety & Consistency Design

- **Distinct physical database probe (`assertDistinctPhysicalDatabases`)**: Writes a one-time probe key (`db_migrator.probe`) to the source DB and checks the target DB before starting, preventing accidental self-overwrite when two bindings point to the same physical D1 database.
- **Foreign-key topological sorting & FTS5 handling (`server/schema.ts`)**:
  - Skips internal `sqlite_*` and `_cf_*` objects as well as FTS5 shadow tables (`*_data`, `*_idx`, `*_content`, `*_docsize`, `*_config`).
  - Inspects `PRAGMA foreign_key_list` to create and populate parent tables before child tables, and drops them in reverse order when overwriting.
  - Copies FTS5 virtual tables by preserving explicit `rowid` (`DELETE` + `INSERT (rowid, ...)`).
- **Control-key exclusion**: Excludes `db_migrator.job` and `db_migrator.probe` when counting or copying `site_settings`.
- **Bounded chunk budgets (`server/engine.ts`)**: Each queue message copies at most **25 rows** (`COPY_ROW_LIMIT = 25`) and caps estimated payload at **256 KB** (`COPY_PAYLOAD_BUDGET_BYTES`), staying safely within Workers CPU and D1 batch limits.

## Manifest & Capabilities

| Field | Value |
| --- | --- |
| `manifestVersion` | `2` |
| `id` | `db-migrator` |
| `kind` | `plugin` |
| `defaultEnabled` | `true` (once opt-in registered in `rin.config.ts`) |
| `server` | `./src/server.ts` |
| `admin` | `./src/admin.ts` |
| `serverCapabilities.routes` | `["/v1/admin/db-migrator"]` |
| `serverCapabilities.services` | `["queue"]` |

Server dependencies: `inject: { required: ["router"], optional: ["queue"] }`.

## HTTP API & Queue State Machine

### Admin HTTP API

Mounted at `/api/v1/admin/db-migrator`, guarded by `requirePermission("site:manage")` and `cacheScopeMiddleware("none")`:

| Method & Path | Payload / Query | Description |
| --- | --- | --- |
| `GET /api/v1/admin/db-migrator/status` | Optional `?light=1` (skips row counting for fast polling) | Lists all detected D1 bindings (`resolveAllD1Bindings`), `queueBound` flag, and current `job`. |
| `POST /api/v1/admin/db-migrator/start` | `{ sourceBinding, targetBinding, overwriteTarget? }` | Validates both bindings exist and are physically distinct; returns `409 CONFLICT` if target is non-empty and `overwriteTarget` is false. Introspects schema, stores job state, enqueues `db-migrator:prepare`, and responds with `202 Accepted`. |
| `POST /api/v1/admin/db-migrator/cancel` | None | Marks a `running` job as `cancelled`; in-flight queue handlers exit immediately upon seeing the cancelled state. |
| `DELETE /api/v1/admin/db-migrator/job` | None | Clears finished, failed, or cancelled job state (`409 CONFLICT` while running). |

### Three-Phase Queue Pipeline

| Phase / Queue `type` | Chunk Size | Behavior |
| --- | --- | --- |
| 1. `db-migrator:prepare` | 8 DDL statements (`DDL_CHUNK_SIZE = 8`) | If `overwriteTarget` is true, runs `dropStatements` first, then applies normalized `CREATE ... IF NOT EXISTS` statements for tables, virtual tables, indexes, views, and triggers. Transitions to `copying` (or `verifying` if all tables are empty). |
| 2. `db-migrator:copy-chunk` | <= 25 rows & <= 256 KB | Advances rowid tables via keyset cursor (`WHERE rowid > ?`), and `WITHOUT ROWID` tables via ordered `LIMIT/OFFSET`. Uses `INSERT OR REPLACE` so Queue retries remain idempotent. |
| 3. `db-migrator:verify` | 8 tables (`VERIFY_TABLE_CHUNK = 8`) | Compares source vs. target row counts per table. Marks the job `completed` if every table matches, or `completed_with_warnings` if any drift occurred. |

## Database Tables & Migrations

No dedicated database tables or migrations. Job state is stored in the primary database's `site_settings` table under `db_migrator.job` (and `db_migrator.probe` during preflight checks).

## Installation & Migration Workflow

1. **Enable the opt-in built-in plugin** via `RIN_PLUGINS` (or register it in `rin.config.ts`):

```bash
RIN_PLUGINS="builtin:db-migrator"
```

```ts
// Or register in rin.config.ts
export default {
  plugins: [
    // ...other plugins
    "./plugins/db-migrator",
  ],
};
```

2. **Bind both source and target D1 databases in `wrangler.jsonc`** (with `TASK_QUEUE` enabled):

```jsonc
{
  "d1_databases": [
    { "binding": "DB", "database_name": "rin-old", "database_id": "<old-id>" },
    { "binding": "DB_NEW", "database_name": "rin-apac", "database_id": "<new-id>" }
  ]
}
```

3. Deploy, open **Admin -> System -> D1 Database Migrator** (`/db-migrator`), pick `DB` as source and `DB_NEW` as target, and start the migration.
4. Once status reaches `completed` with all tables verified, update `DB` in `wrangler.jsonc` to point to the new `database_id`, remove the temporary binding (and optionally remove `./plugins/db-migrator`), and redeploy.
