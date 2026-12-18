# AI Summary

`ai-summary` (`@openrin/plugin-ai-summary`) is Rin's official AI-powered article summarization plugin. Using `@openrin/server/ai-provider`, it calls any configured OpenAI-compatible API or Cloudflare Workers AI to generate a concise 2–3 sentence plain-text summary in the translation's exact locale, writes the result to `entry_translations.ai_summary`, and bumps the global cache epoch to invalidate edge caches.

## Architecture & Directory Layout

Source lives in `plugins/ai-summary/`. It requires no standalone D1 migrations—it reuses `entry_translations.ai_summary` from `entries` and the global `ai.config` setting:

```text
plugins/ai-summary/
├── rin.plugin.json
├── package.json
└── src/
    ├── config.ts                    # Plugin config schema (autoSummarizeOnPublish)
    ├── server.ts                    # Server entry: Queue consumer, publish listener & sync event handler
    ├── admin.ts                     # Admin entry: registers editor:actions toolbar button
    ├── server/
    │   └── generate.ts              # Summary generation & D1 write-back + cache epoch bump
    └── admin/
        └── AiSummaryAction.vue      # Editor toolbar "AI Summary" action button
```

### Execution Modes

- **Asynchronous Queue mode**: Enqueues `{ type: "ai-summary", data: { entryId, locale } }` onto `TASK_QUEUE`. The `ai-summary` queue consumer runs `generateAiSummaryForEntry` in the background without blocking HTTP requests.
- **Synchronous event mode**: When an editor clicks **AI Summary** with unsaved draft overrides (`title` / `contentMd`), `POST /api/v1/admin/entries/:id/ai-summary` dispatches `emit.bail("ai-summary:generate", ...)` to return `{ ok, aiSummary }` immediately.
- **Auto-summarize on publish**: When `autoSummarizeOnPublish` is enabled in plugin config, the plugin subscribes to `entry:after-publish` and summarizes the entry's primary translation automatically.

## Manifest, Capabilities & Config Schema

### `rin.plugin.json`

| Field | Value |
| --- | --- |
| `manifestVersion` | `2` |
| `id` | `ai-summary` |
| `kind` | `plugin` |
| `defaultEnabled` | `false` |
| `server` | `./src/server.ts` |
| `admin` | `./src/admin.ts` |
| `configSchema` | `./src/config.ts` |
| `serverCapabilities.events` | `["entry:after-publish", "ai-summary:generate"]` |
| `serverCapabilities.services` | `["queue"]` |

Server dependencies: `inject: { required: ["queue", "ai"], optional: ["db"] }`.

### Config Schema (`src/config.ts`)

| Key | Type | Default | Description |
| --- | --- | --- | --- |
| `autoSummarizeOnPublish` | `boolean` | `false` | Automatically generate an AI summary whenever `entry:after-publish` fires. |

### AI Provider Settings

Credentials and model configuration are read from `site_settings` (`ai.config`), managed in **Admin -> Settings -> AI**. Fallback defaults are:

- `apiUrl`: `https://api.openai.com/v1`
- `model`: `gpt-4o-mini`
- `prompt`: `Summarize the following article concisely.`

`generateAiSummaryForEntry` truncates input content to 8,000 characters, calls `runAiChatCompletion` with `temperature: 0.3`, `maxTokens: 300`, and `timeoutMs: 20000`, and instructs the model to write strictly in the target translation's locale (2–3 plain-text sentences under 150 words / 200 CJK characters with no Markdown headings or prefix labels).

## HTTP Entry, Queue & Event Contracts

This plugin does not mount its own HTTP router; it integrates cleanly with `entries` through Queue messages, kernel events, and Admin UI slots:

### Trigger Endpoint (Provided by `entries`)

- `POST /api/v1/admin/entries/:id/ai-summary` (requires entry ownership or admin role, plus `ai-summary` enabled):
  - **Without `title`/`contentMd` overrides**: Enqueues `{ type: "ai-summary", data: { entryId, locale } }` and responds with `{ ok: true, queued: true }`.
  - **With `title`/`contentMd` overrides**: Invokes `ai-summary:generate` synchronously and responds with `{ ok, aiSummary, reason? }`.

### Queue Handler

| Task `type` | Payload | Behavior |
| --- | --- | --- |
| `ai-summary` | `{ entryId: number, locale?: string }` | Loads the requested `locale` translation (or first translation by `sort_order ASC, id ASC`), generates the summary, and persists it to `entry_translations.ai_summary`. |

### Events

| Event Name | Role | Payload / Return |
| --- | --- | --- |
| `entry:after-publish` | Listener (active only if `autoSummarizeOnPublish: true`) | `{ entryId, db?, env? }` |
| `ai-summary:generate` | Listener (`bail` return) | Input: `{ db, entryId, locale?, override?: { title?, contentMd? }, requestLocale?, env? }`; Output: `{ ok: boolean, aiSummary?: string, reason?: string }` |

### Admin Slot

`src/admin.ts` registers `AiSummaryAction.vue` in the `editor:actions` slot (`id: "ai-summary:action"`, `order: 20`), accepting `entryId`, `aiGenerating`, and `onGenerateAiSummary` props.

## Database Tables & Migrations

No dedicated tables or migrations. Persistence runs as an atomic 2-statement D1 `batch`:

1. `UPDATE entry_translations SET ai_summary = ?, updated_at = ? WHERE id = ?`
2. `prepareCacheEpochBumpStatement(db, nowIso)` to invalidate edge and static page caches.

## Configuration & Extension

1. Configure your AI provider in **Admin -> Settings -> AI** (API URL, model, API key, or Workers AI binding).
2. Enable `ai-summary` in **Modules** (disabled by default).
3. Optionally turn on automatic summarization on publish via plugin settings or `rin.config.ts`:

```ts
// rin.config.ts
export default {
  plugins: [
    {
      id: "ai-summary",
      config: {
        autoSummarizeOnPublish: true,
      },
    },
  ],
};
```

Other server plugins can trigger summaries programmatically either by enqueuing `{ type: "ai-summary", data: { entryId, locale } }` or by calling `kernel.events.bail("ai-summary:generate", payload)`.
