# AI 摘要

`ai-summary`（包名 `@openrin/plugin-ai-summary`）是 Rin 官方内置的 AI 文章摘要插件。它通过 `@openrin/server/ai-provider` 调用全局配置的 OpenAI 兼容接口或 Cloudflare Workers AI，为文章的指定语言译文生成 2–3 句简洁纯文本摘要，并将结果写回 `entry_translations.ai_summary`，同时递增缓存版本号（Cache Epoch）以触发边缘缓存失效。

## 架构与目录结构

插件位于 `plugins/ai-summary/`，不包含独立数据库迁移（直接复用 `entries` 插件的 `entry_translations.ai_summary` 字段与全局 `ai.config` 配置）：

```text
plugins/ai-summary/
├── rin-plugin.json
├── package.json
└── src/
    ├── config.ts                    # 插件配置 Schema（autoSummarizeOnPublish）
    ├── server.ts                    # 服务端入口：Queue 消费者、发布钩子与同步生成事件
    ├── admin.ts                     # 管理端入口：注册 editor:actions 插槽按钮
    ├── server/
    │   └── generate.ts              # 摘要生成核心逻辑与 D1 写回
    └── admin/
        └── AiSummaryAction.vue      # 文章编辑器工具栏「生成 AI 摘要」按钮
```

### 同步与异步双执行模式

- **异步队列模式（推荐用于后台自动或已保存文章）**：向 Cloudflare Queue（`TASK_QUEUE`）投递 `{ type: "ai-summary", data: { entryId, locale } }`，由 `server.ts` 注册的 Queue 处理器异步执行 `generateAiSummaryForEntry`，避免阻塞请求。
- **同步事件模式（用于编辑器未保存草稿预览）**：当管理端请求 `POST /api/v1/admin/entries/:id/ai-summary` 携带 `title` 或 `contentMd` 覆盖内容时，`entries` 插件通过 `emit.bail("ai-summary:generate", ...)` 直接调用本插件执行即时生成并返回 `{ ok, aiSummary }`。
- **发布后自动生成**：当插件配置项 `autoSummarizeOnPublish` 为 `true` 时，监听 `entry:after-publish` 事件自动为默认译文生成摘要。

## 清单、能力与配置 Schema

### `rin-plugin.json`

| 字段 | 值 |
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

服务端依赖声明：`inject: { required: ["queue", "ai"], optional: ["db"] }`。

### 插件配置 Schema（`src/config.ts`）

| 配置键 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `autoSummarizeOnPublish` | `boolean` | `false` | 开启后，每次发布文章触发 `entry:after-publish` 时自动生成 AI 摘要。 |

### AI 模型与凭据配置

本插件复用平台级 `site_settings` 键 `ai.config`（通过管理后台「设置 -> AI 配置」统一维护），默认回退参数为：

- `apiUrl`：`https://api.openai.com/v1`
- `model`：`gpt-4o-mini`
- `prompt`：`Summarize the following article concisely.`

调用 `runAiChatCompletion` 时固定使用 `temperature: 0.3`、`maxTokens: 300`、`timeoutMs: 20000`，源正文截断至前 8000 字符，并强制要求模型严格按照目标译文的语言（如 `zh-CN`、`en`、`ja`）输出 2–3 句无标题、无前缀的纯文本摘要（不超过 150 英文词 / 200 中文字符）。

## HTTP 入口、Queue 与事件契约

本插件自身不单独挂载 HTTP 路由，而是通过 Queue、内核事件与管理端插槽与 `entries` 插件解耦协作：

### 触发入口（由 `entries` 插件暴露）

- `POST /api/v1/admin/entries/:id/ai-summary`（需文章管理权限且 `ai-summary` 模块已启用）：
  - **无 `title`/`contentMd` 覆盖**：入队 `{ type: "ai-summary", data: { entryId, locale } }`，返回 `{ ok: true, queued: true }`。
  - **带 `title`/`contentMd` 覆盖**：通过 `ai-summary:generate` 事件同步生成并写回数据库，返回 `{ ok, aiSummary, reason? }`。

### Queue 处理器

| 任务 `type` | Payload | 行为 |
| --- | --- | --- |
| `ai-summary` | `{ entryId: number, locale?: string }` | 读取指定 `locale`（或默认 `sort_order ASC, id ASC` 第一条）译文，调用 AI 接口并更新 `entry_translations.ai_summary`。 |

### 事件契约

| 事件名 | 方向 | Payload / 返回值 |
| --- | --- | --- |
| `entry:after-publish` | 监听（仅当 `autoSummarizeOnPublish: true`） | `{ entryId, db?, env? }` |
| `ai-summary:generate` | 监听（`bail` 同步返回） | 入参：`{ db, entryId, locale?, override?: { title?, contentMd? }, requestLocale?, env? }`；返回：`{ ok: boolean, aiSummary?: string, reason?: string }` |

### 管理端插槽

`src/admin.ts` 向编辑器工具栏插槽 `editor:actions` 注册组件 `AiSummaryAction.vue`（`id: "ai-summary:action"`, `order: 20`），接收 `entryId`、`aiGenerating` 与 `onGenerateAiSummary` props。

## 数据库表与迁移

无独立数据库迁移。写入操作通过一次 D1 `batch` 完成：

1. `UPDATE entry_translations SET ai_summary = ?, updated_at = ? WHERE id = ?`
2. `prepareCacheEpochBumpStatement(db, nowIso)`（递增站点缓存纪元，刷新边缘与 R2 镜像缓存）

## 安装、配置与扩展

1. 在管理后台「设置 -> AI」配置 API Base URL、Model 与 API Key（或配置 Workers AI 绑定）。
2. 在「模块管理」启用 `ai-summary`（默认关闭）。
3. 如需发布时自动触发，可在插件配置或 `rin.config.ts` 中启用 `autoSummarizeOnPublish`：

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

其他插件若需以编程方式触发某篇文章的摘要生成，可直接向队列发送 `ai-summary` 任务，或调用 `kernel.events.bail("ai-summary:generate", payload)`。
