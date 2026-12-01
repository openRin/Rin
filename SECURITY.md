# Security Policy

## Maintenance Status

Rin is currently in low-maintenance mode and is not under active day-to-day development. Responses and fixes are best effort, with no guaranteed SLA. Maintainers primarily review and merge focused community pull requests when time permits.

For confirmed in-scope security issues or hardening improvements, reporters are welcome to include a minimal, tested pull request (or a patch in the private advisory) rebased onto `main`.

## Supported Versions

Security support covers the latest release and the current `main` branch only.

## Reporting a Vulnerability

Keep vulnerability reports and reproduction details out of public issues. Submit them through [GitHub Private Vulnerability Reporting](https://github.com/openRin/Rin/security/advisories/new).

Include the affected release or commit, the attacker’s starting permissions, and a reproducible proof of concept (PoC) that demonstrates a real trust boundary crossing and its concrete impact.

## Threat Model

Rin is a self-hosted personal blog with a React frontend, a Cloudflare Workers backend, and a D1 database. The administrator is the trusted site owner. The `adminOnly` guard enforces administrator access on routes that use it. Anonymous visitors and signed-in non-admin users are untrusted.

In-scope vulnerabilities cross a trust boundary. Examples include bypassing authentication or authorization, escalating privileges, and injecting code or markup through untrusted user input into a privileged or trusted context.

## Out of Scope / Intended Behavior

- **Raw HTML and scripts in admin-authored Markdown.** Posts and moments use `rehype-raw` to render raw HTML so site owners can embed iframes, custom widgets, and other markup. Reports based solely on the trusted owner supplying HTML or scripts, including “author-to-reader XSS” reports, are out of scope. Public comment bodies are rendered as plain text and bypass `rehype-raw`.
- **Admin-configured external URLs.** Requests to destinations selected by the trusted owner, including webhooks, RSS URLs, and friend links, are out of scope (“admin SSRF”).
- **Missing optional hardening.** Missing headers such as CSP or HSTS, or missing rate limiting, are out of scope without a reproducible PoC showing concrete impact across a trust boundary. Operators can configure these protections at the Cloudflare edge. [CSP](https://developers.cloudflare.com/fundamentals/reference/policies-compliances/content-security-policies/) · [HSTS](https://developers.cloudflare.com/ssl/edge-certificates/additional-options/http-strict-transport-security/) · [Rate limiting](https://developers.cloudflare.com/waf/rate-limiting-rules/)
- **Public enumeration.** Listing or discovering content or metadata that is already public is out of scope.
- **Self-hosting misconfiguration.** Issues caused by an operator’s deployment settings, environment variables, or handling of secrets are out of scope.
- **Unvalidated findings.** Low-effort submissions and automated AI or scanner reports that ignore this threat model are out of scope.

## CVE & Disclosure Policy

Maintainers publish security advisories and request CVE IDs only for confirmed, in-scope vulnerabilities. Maintainers will formally dispute out-of-scope CVE assignments and request their rejection.
