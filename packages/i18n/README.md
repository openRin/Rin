# @openrin/i18n

Lightweight i18n dictionaries, locale routing helpers, and typed translator for Rin themes and plugins.

## Install

```bash
bun add -D @openrin/i18n
```

## Entrypoints

- `@openrin/i18n` — Built-in locale dictionaries and `createTranslator`.
- `@openrin/i18n/routing` — `resolveLocaleFromPath` and `buildLocalizedPath`.
- `@openrin/i18n/errors` — Server error localization helpers.
- `@openrin/i18n/async` — On-demand dictionary loader.

## Example

```ts
import { buildLocalizedPath } from "@openrin/i18n/routing";

const url = buildLocalizedPath("/archive", "zh-CN", "en", ["en", "zh-CN"]);
```
