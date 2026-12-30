# 数据导入与备份

`importer` 基于 Workers 原生流式 ZIP 引擎，提供全站一键备份与从 Markdown、WordPress XML 或 Rin 归档的选择性恢复。

**插件 ID**：`importer` · **默认启用**：是 · **后台入口**：系统 → 导入导出 · **可选绑定**：`r2`（恢复内嵌图片）

- **流式全站备份**：导出人类可读的 `rin-export-v2` ZIP 包（含多语言文章、页面、随笔、评论、友链与本地图片附件）。
- **多格式导入**：支持带 YAML Frontmatter 的 Markdown 批量导入、WordPress WXR XML 导入以及 Rin 归档（`v1` / `v2`）恢复。
- **选择性恢复**：上传归档时可按需勾选仅恢复文章、随笔、友链或评论（上传上限 **50 MB**）。
- **零依赖原生安全**：基于 `CompressionStream("deflate-raw")` 流式打包，解压端严格拦截路径穿越条目。


## 界面预览

![后台内容导入与备份工作台（Markdown / WordPress XML / Rin ZIP）](/screenshots/plugin-importer-admin.webp)

## 后台使用与支持格式

前往 **管理后台 → 系统 → 导入导出**（`/import`）：

- **一键备份**：点击 **导出全站备份**，流式下载 `rin-backup-YYYY-MM-DD.zip`。
- **Markdown 导入**：解析 `title`、`slug`、`summary`/`description`/`excerpt`、`date`/`published`/`publishedAt`、`cover`/`coverImage`/`avatar`、`status`、`type`、`tags` 等 Frontmatter 字段。
- **WordPress XML 导入**：解析 WXR 文章与页面正文（CDATA）、发布时间、`post_tag`/`category` 标签分类及文章评论（含嵌套回复、审核状态与安全链接过滤）。
- **Rin 归档恢复**：同时兼容旧版 `rin-export-v1`（扁平 JSON）与新版 `rin-export-v2`（`posts/<slug>/index.md`、`index.<locale>.md` + 附件图片）。从 Rin v0.3.x 迁移请参阅 [从 Rin v0.3.x 迁移](../guide/migration-v0.md)。

<details>
<summary>开发者参考（API、ZIP 引擎限制、归档结构与 curl 脚本）</summary>

### 能力与 HTTP API（需 `site:manage`）

- 入口：`server: ./src/server.ts`、`admin: ./src/admin.ts`（无独立数据库表）；`bindings: ["r2"]`
- 路由挂载：`/api/v1/admin/import`

| 方法 | 路径 | 请求格式 | 说明 |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/v1/admin/import/markdown` | JSON | 批量导入 Markdown Frontmatter 文章 |
| `POST` | `/api/v1/admin/import/wordpress` | JSON | 解析并导入 WordPress WXR XML |
| `POST` | `/api/v1/admin/import/rin-archive` | `multipart/form-data` | 上传最大 **50 MB** ZIP；字段：`file`、`locale`、`includeEntries`、`includeMoments`、`includeFriends`、`includeComments` |
| `GET` | `/api/v1/admin/import/export` | 无 | 流式下载 `rin-export-v2` 全站备份 ZIP |

### 流式 ZIP 引擎与安全上限（`lib/zip-native.ts`）

- 文本文件（JSON / Markdown / SVG）使用 Deflate（method `8`）压缩；已压缩位图（PNG/JPEG/WebP）直接 Store（method `0`）以节省 Worker CPU。
- 安全限制：`MAX_ARCHIVE_UPLOAD_BYTES = 50 MB`、`MAX_ZIP_ENTRIES = 20000`、`MAX_ENTRY_BYTES = 32 MB`、`MAX_TOTAL_BYTES = 96 MB`；自动跳过绝对路径与含 `..` 的路径穿越条目。

### `rin-export-v2` 目录结构

```text
rin-backup-2026-12-18.zip
├── manifest.json            # { version: "rin-export-v2", source, exportedAt }
├── comments.json            # 全站评论（含父子关系与状态）
├── friends.json             # 友链列表与审核状态
├── posts/<slug>/
│   ├── index.md             # 主语言文章（YAML Frontmatter + Markdown）
│   ├── index.en.md          # 其他语言译文（index.<locale>.md）
│   └── ...                  # 随文打包的本地图片附件
├── pages/<slug>/index.md    # 独立页面
└── moments/<id>/index.md    # 随笔与多语言译文
```

### 通过脚本调用 API

```bash
# 下载全站备份 ZIP（需管理员 Cookie 或 Bearer API Token）
curl -L -H "Authorization: Bearer <YOUR_TOKEN>" \
  https://blog.example.com/api/v1/admin/import/export \
  -o rin-backup.zip

# 仅恢复文章与随笔
curl -X POST -H "Authorization: Bearer <YOUR_TOKEN>" \
  -F "file=@rin-backup.zip" \
  -F "includeEntries=true" \
  -F "includeMoments=true" \
  -F "includeFriends=false" \
  -F "includeComments=false" \
  https://blog.example.com/api/v1/admin/import/rin-archive
```

</details>
