# AI Summary

`ai-summary` reuses your global AI configuration to generate concise 2–3 sentence plain-text summaries and store them directly on each entry translation.

**Plugin ID**: `ai-summary` · **Default**: Disabled (opt-in) · **Admin Entry**: Entry editor actions · **Optional Bindings**: `ai`, `TASK_QUEUE`

- **Zero extra tables**: Writes straight to `entry_translations.ai_summary` using global `ai.config` credentials.
- **Sync & async modes**: Queues saved posts via Cloudflare Queue; generates inline previews for unsaved editor drafts.
- **Locale-aligned output**: Sends up to 8,000 characters and enforces plain-text output in the target translation's language.


## Screenshots

![AI service configuration in Site Settings (Workers AI / OpenAI-compatible API)](/screenshots/plugin-ai-summary-admin.webp)

## 3-Step Setup

1. Open **Admin → Settings → AI** and configure API Base URL (fallback `https://api.openai.com/v1`), Model (fallback `gpt-4o-mini`), and API Key—or bind Cloudflare Workers AI.
2. Open **Admin → Modules** and enable **AI Summary (`ai-summary`)**.
3. Click **Generate AI Summary** in the entry editor toolbar, or enable `autoSummarizeOnPublish: true` to summarize automatically on publish.

```ts
// rin.config.ts
export default {
  plugins: [
    {
      id: "ai-summary",
      config: { autoSummarizeOnPublish: true },
    },
  ],
};
```

<details>
<summary>Developer Reference (Queue, Events & Model Defaults)</summary>

### Capabilities & Entrypoints

- Entrypoints: `server: ./src/server.ts`, `admin: ./src/admin.ts`, `configSchema: ./src/config.ts` (no migrations or standalone HTTP routes)
- `serverCapabilities`: `events: ["entry:after-publish", "ai-summary:generate"]`, `services: ["queue"]`, `bindings: ["ai"]`
- DI: `inject: { required: ["queue", "ai"], optional: ["db"] }`
- Config schema: `autoSummarizeOnPublish` (`boolean`, default `false`)
- Admin slot: Registers `AiSummaryAction.vue` into `editor:actions` (`id: "ai-summary:action"`, `order: 20`)

### Trigger & Defaults

- Exposed via `entries` at `POST /api/v1/admin/entries/:id/ai-summary`: enqueues `ai-summary` when no overrides are sent; calls `emit.bail("ai-summary:generate", ...)` synchronously when `title`/`contentMd` overrides are provided.
- Model settings: `temperature: 0.3`, `maxTokens: 300`, `timeoutMs: 20000`, input truncated to `8000` chars (≤ 150 English words / 200 Chinese chars).
- Persistence: Single D1 `batch()` updates `entry_translations.ai_summary` and bumps the cache epoch (`prepareCacheEpochBumpStatement`).

</details>
