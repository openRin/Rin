# AI 摘要

`ai-summary` 复用全局 AI 服务配置，为文章自动或手动生成 2–3 句简洁纯文本摘要，并直接写回文章多语言译文记录。

**插件 ID**：`ai-summary` · **默认启用**：否（按需启用） · **后台入口**：文章编辑器操作栏 · **可选绑定**：`ai`、`TASK_QUEUE`

- **即插即用**：无需独立建表，复用 `entries` 的 `ai_summary` 字段与全局 `ai.config` 模型凭据。
- **双模式执行**：已保存文章走 Cloudflare Queue 异步生成，未保存草稿支持编辑器内同步预览生成。
- **多语言严格对齐**：自动截取正文前 8000 字符，强制模型使用目标译文语言输出无标题、无前缀的纯文本摘要。


## 界面预览

![站点设置中的 AI 服务配置界面（Workers AI / OpenAI 兼容 API）](/screenshots/plugin-ai-summary-admin.webp)

## 三步启用与配置

1. 前往 **管理后台 → 设置 → AI 配置**，填写 API Base URL（默认回退 `https://api.openai.com/v1`）、Model（默认回退 `gpt-4o-mini`）与 API Key，或绑定 Cloudflare Workers AI。
2. 前往 **管理后台 → 功能模块**，启用 **AI 摘要（`ai-summary`）**。
3. 在文章编辑器操作栏点击 **生成 AI 摘要**，或在插件配置中开启 `autoSummarizeOnPublish: true`，发布文章时自动入队生成。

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
<summary>开发者参考（Queue、事件契约与默认参数）</summary>

### 能力与入口

- 入口：`server: ./src/server.ts`、`admin: ./src/admin.ts`、`configSchema: ./src/config.ts`（无独立迁移与 HTTP 路由）
- `serverCapabilities`：`events: ["entry:after-publish", "ai-summary:generate"]`、`services: ["queue"]`、`bindings: ["ai"]`
- DI 依赖：`inject: { required: ["queue", "ai"], optional: ["db"] }`
- 配置项：`autoSummarizeOnPublish`（`boolean`，默认 `false`）
- 后台插槽：向 `editor:actions` 注册 `AiSummaryAction.vue`（`id: "ai-summary:action"`, `order: 20`）

### 触发入口与模型参数

- 由 `entries` 暴露 `POST /api/v1/admin/entries/:id/ai-summary`：无覆盖正文时入队 `ai-summary` 返回 `{ ok: true, queued: true }`；携带 `title`/`contentMd` 时通过 `emit.bail("ai-summary:generate", ...)` 同步生成并写回。
- 调用参数：`temperature: 0.3`、`maxTokens: 300`、`timeoutMs: 20000`、正文截断 `8000` 字符（不超过 150 英文词 / 200 中文字符）。
- 数据库写入：单次 `db.batch()` 更新 `entry_translations.ai_summary` 并推进缓存纪元（`prepareCacheEpochBumpStatement`）。

</details>
