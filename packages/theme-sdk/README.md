# @openrin/theme-sdk

Synchronous Micro-JSX SSR runtime, layout primitives, and theme contracts for authoring Rin themes outside the main repository.

## Install

```bash
bun add -D @openrin/theme-sdk @openrin/contracts @openrin/i18n
```

Configure `tsconfig.json`:

```json
{
  "compilerOptions": {
    "jsx": "react-jsx",
    "jsxImportSource": "@openrin/theme-sdk"
  }
}
```

## Entrypoints

- `@openrin/theme-sdk` — `defineTheme`, `defineThemeMeta`, `Column`, `Row`, `Grid`, `Masonry`, `Container`, `Surface`, `Text`, `Avatar`, `Badge`, `Spacer`, `Icon`, `RawHtml`, `renderHtmlDocument`, and ViewModel types.
- `@openrin/theme-sdk/jsx-runtime` & `@openrin/theme-sdk/jsx-dev-runtime` — Zero-dependency synchronous JSX runtime.
