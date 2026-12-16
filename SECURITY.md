# Security Policy

## Reporting a Vulnerability

Please keep vulnerability reports and reproduction details out of public issues. Submit them privately through [GitHub Private Vulnerability Reporting](https://github.com/openRin/Rin/security/advisories/new).

Include the affected commit or release, attacker starting permissions, and a reproducible proof of concept demonstrating concrete impact across a trust boundary.

---

## Threat Model

Rin is a self-hosted blogging platform powered by Sync Micro-JSX SSR, Vue 3 (Admin SPA), Micro-Fetch Router, Cloudflare Workers, and D1:

- **Trusted roles**: `admin` (full site, theme, module, and user control) and `author` (creates and edits own posts, moments, and media).
- **Untrusted visitors**: anonymous readers and `member` accounts (comment submission, friend link applications).

In-scope vulnerabilities cross a trust boundary (e.g., auth/RBAC bypass, privilege escalation, arbitrary HTML/SVG script injection from untrusted comments, or unauthorized data exposure).

---

## Out of Scope / Intended Behavior

- **Admin-configured external URLs** — Requests to URLs set by the site administrator (webhooks, friend links, OAuth endpoints, AI API bases, S3 endpoints) are intended functionality.
- **Allowlisted author embeds** — All authored HTML passes through `sanitizeRenderedHtml` in `@openrin/markdown/edge`; public guest comments accept plain text only.
- **Public content & metadata** — Published posts, moments, tags, friends, feeds, and site identity endpoints are public by design.
- **Operator misconfiguration** — Security issues caused by operator deployment configuration, CORS allowlist choices, or secret exposure.
- **Optional Cloudflare edge headers** — Missing optional edge rules (CSP, HSTS, rate limiting) without an actionable trust-boundary exploit.

---

## Disclosure

Maintainers publish security advisories and request CVE IDs only for confirmed, in-scope vulnerabilities.
