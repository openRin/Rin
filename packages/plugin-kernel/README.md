# `@openrin/plugin-kernel`

Workers-native, performance-first Cordis-style plugin micro-kernel for Rin.

## Subpath Exports

- `@openrin/plugin-kernel` — Core micro-kernel (`createKernel`, `Context`, `Service`, `Fiber`, `EventBus`, `PluginReconciler`, `definePlugin`)
- `@openrin/plugin-kernel/server` — Server runtime service contracts, domain events catalog, and `defineServerPlugin`
- `@openrin/plugin-kernel/ssr` — SSR runtime registry (`SsrRegistry`) and `defineSsrPlugin`
- `@openrin/plugin-kernel/admin` — Admin Console registry (`AdminRegistry`) and `defineAdminPlugin`
- `@openrin/plugin-kernel/schema` — Declarative JSON-serializable `PluginConfigSchema` helpers
