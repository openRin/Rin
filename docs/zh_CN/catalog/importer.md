# 数据导入与备份

`importer`（包名 `@openrin/plugin-importer`）是 Rin 官方的站点内容导入与全量备份插件。它完全运行在 Cloudflare Workers 原生 API 之上（基于 `CompressionStream("deflate-raw")` / `DecompressionStream("deflate-raw")` 的零依赖 ZIP 引擎），支持 Markdown Frontmatter 批量导入、WordPress WXR XML 导入以及 Rin 标准归档（`rin-export-v1` / `rin-export-v2`）的流式导出与选择性恢复。

## 架构与目录结构

插件位于 `plugins/importer/`，无独立数据库表，直接操作文章、随笔、评论、友链与媒体表：

```text
plugins/importer/
├── rin-plugin.json
├── package.json
└── src/
    ├── server.ts                            # 服务端入口：延迟挂载 /v1/admin/import
    ├── admin.ts                             # 管理端入口：注册 /import 路由与系统菜单项
    ├── server/
    │   └── importer.ts                      # HTTP 路由与上传体积限制（50 MB）
    ├── lib/
    │   ├── zip-native.ts                    # Workers 原生流式 ZIP 打包与安全解压（防路径穿越）
    │   ├── archive-types.ts                 # Rin 归档 v1 / v2 类型定义
    │   ├── archive-yaml.ts                  # Frontmatter 序列化与相对路径解析
    │   ├── archive-writer.ts                # Rin 归档 ZIP 构建器
    │   ├── archive-reader.ts                # v1 JSON 与 v2 Markdown 目录归档解析器
    │   ├── archive-media.ts                 # 图片 URL 提取、MIME 推断与 SVG 判定
    │   ├── importer-parsers.ts              # Markdown Frontmatter 与 WordPress WXR XML 解析
    │   ├── importer-entries.ts              # Markdown / WordPress 批量写入协调
    │   ├── importer-entries-batch.ts        # D1 批处理写入文章与标签
    │   ├── importer-archive.ts              # 归档导出/导入门面入口
    │   ├── importer-archive-export.ts       # 流式全站备份导出（含文章/页面/随笔/评论/友链/媒体）
    │   ├── importer-archive-import.ts       # 归档解压、媒体转存与内容恢复总控
    │   ├── importer-archive-import-media.ts # 内嵌图片上传至 R2 并重写 Markdown 相对路径
    │   ├── importer-archive-import-content.ts # 文章与随笔恢复
    │   ├── importer-archive-import-social.ts  # 评论与友链恢复
    │   └── importer-archive-import-persist.ts # D1 持久化与缓存纪元刷新
    └── admin/
        ├── ImporterPage.vue                 # 导入与一键备份界面
        └── api.ts                           # 管理端 API 封装与前端缓存失效
```

### Workers 原生流式 ZIP 引擎（`lib/zip-native.ts`）

- 导出接口 `GET /api/v1/admin/import/export` 使用 `createNativeZipStream` 边生成边推送字节流，避免大备份撑爆 Worker 内存。
- 文本文件（JSON / Markdown / SVG）采用 Deflate（method `8`）压缩，已压缩位图（PNG/JPEG/WebP 等）直接采用 Store（method `0`）存储，节省 CPU 时间。
- 解压端 `unzipNative` 严格校验 `isSafeZipPath`，自动跳过绝对路径与包含 `..` 的路径穿越条目。

## 清单与能力声明

| 字段 | 值 |
| --- | --- |
| `manifestVersion` | `2` |
| `id` | `importer` |
| `kind` | `plugin` |
| `defaultEnabled` | `true` |
| `server` | `./src/server.ts` |
| `admin` | `./src/admin.ts` |
| `serverCapabilities.routes` | `["/v1/admin/import"]` |

服务端依赖声明：`inject: ["router"]`。

## HTTP API 契约

所有路由均挂载在 `/api/v1/admin/import`，要求 `site:manage` 权限：

| 方法与路径 | 请求格式 | 说明 |
| --- | --- | --- |
| `POST /api/v1/admin/import/markdown` | JSON（`ImportMarkdownSchema`） | 批量导入 Markdown 文件，解析 YAML Frontmatter（支持 `title`、`slug`、`summary`/`description`/`excerpt`、`date`/`published`/`publishedAt`、`cover`/`coverImage`/`avatar`、`status`、`type`、`tags` 行内数组或多行列表）。 |
| `POST /api/v1/admin/import/wordpress` | JSON（`ImportWordPressSchema`） | 解析 WordPress WXR XML 中的文章、CDATA 正文、发布时间与 `post_tag`/`category` 分类标签并批量写入。 |
| `POST /api/v1/admin/import/rin-archive` | `multipart/form-data` | 上传最大 **50 MB** 的 Rin ZIP 归档。字段：`file`（必填）、`locale`（可选默认语言）、`includeEntries`、`includeMoments`、`includeFriends`、`includeComments`（默认均为 `true`，至少勾选一项）。 |
| `GET /api/v1/admin/import/export` | 无请求体 | 流式下载 `rin-backup-YYYY-MM-DD.zip`（`Content-Type: application/zip`），使用 `rin-export-v2` 格式打包站点全部内容与媒体。 |

### Rin 归档格式（`rin-export-v2` vs `rin-export-v1`）

`archive-reader.ts` 同时兼容旧版 `rin-export-v1`（扁平 JSON：`feeds.json`、`moments.json`、`comments.json`、`friends.json`、`images.json`）以及新版人类可读的 `rin-export-v2` 目录结构：

```text
rin-backup-2026-12-18.zip
├── manifest.json            # { version: "rin-export-v2", source: "next", exportedAt }
├── comments.json            # 全站评论（含父子关系与状态）
├── friends.json             # 友链列表与审核状态
├── posts/<slug>/
│   ├── index.md             # 主语言文章（YAML Frontmatter + Markdown）
│   ├── index.en.md          # 其他语言译文（按 index.<locale>.md 命名）
│   └── ...                  # 随文打包的本地图片附件
├── pages/<slug>/
│   └── index.md             # 独立页面
└── moments/<id>/
    └── index.md             # 随笔与多语言译文
```

## 数据库表与迁移

无独立数据库表或迁移。导入流程直接写入核心博客表（`entries`、`entry_translations`、`tags`、`entry_tags`、`moments`、`comments`、`friends`、`media` 等），并在导入完成后刷新站点缓存纪元。

## 配置与使用示例

### 管理后台入口

`src/admin.ts` 在管理后台「系统」菜单下注册 `/import` 路由（`order: 30`）。

### 通过脚本调用导出与导入 API

```bash
# 下载全站备份 ZIP（需持有管理员 Cookie 或 Bearer API Token）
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

### 扩展自定义导入源

若需为其他博客平台（如 Hexo、Hugo、Ghost）编写导入工具，既可直接将源站文章组织成 `rin-export-v2` ZIP 包上传至 `/api/v1/admin/import/rin-archive`（连同多语言与本地图片一并恢复），也可以将文章转换后批量提交至 `/api/v1/admin/import/markdown`。
