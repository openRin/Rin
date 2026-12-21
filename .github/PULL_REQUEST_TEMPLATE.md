## Summary

Briefly describe what changed and why.

## Implicit Assumptions & Blind-Spot Check

- **Explicit assumptions**: <!-- What unstated constraints did this change rely on? -->
- **Non-goals / trade-offs**: <!-- What was intentionally left out or traded off? -->
- **Top pre-mortem failure mode**: <!-- If this breaks in production next week, what is the most likely cause and how is it mitigated? -->

## Linked Issue

- Fixes # (or `N/A` if not linked to an issue)

## Target Branch

- [ ] `main` (default integration branch)
- [ ] `release/*` (cherry-pick / release stabilization)

## Verification Evidence

Paste concise output or summary of local verification (`bun run build`, `bun run check`, `bun run lint`, `bun run test`, etc.):

```text
```

## Checklist

- [ ] `bun run lint`
- [ ] `bun run check`
- [ ] `bun run test`
- [ ] `bun run build`
- [ ] Bilingual docs updated (`docs/zh_CN/` and `docs/en_US/`) if architecture, plugins, bindings, env vars, or user-facing features changed
