# Security Policy

## Reporting a Vulnerability

Please do not disclose security vulnerabilities in public issues or pull requests.
Report security concerns privately via [GitHub Security Advisories](https://github.com/koxircom/agent-web-plus/security/advisories/new) or contact the repository maintainers directly.

Include:
- Affected version (`package.json` / UI version badge)
- Reproduction steps or proof of concept
- Impact assessment (auth bypass, path traversal, CSRF, token exposure, etc.)

## Security Architecture Highlights

- **Authentication & Throttling**: When `PI_WEB_PASSWORD` is configured, `proxy.ts` enforces HMAC-signed session cookies (`pi_web_session`) or Basic Auth for API callers with shared progressive backoff throttling (`lib/auth-throttle.ts`).
- **Health Probe Isolation**: Unauthenticated `GET /api/health` returns only `{ ok, status, version, uptimeSeconds }`. Detailed diagnostics (`GET /api/health?detail=1`) require valid authentication when password protection is enabled and never expose host filesystem paths.
- **Host, Origin & Path Guards**: `lib/request-security.ts` and `lib/path-security.ts` validate request origins/hosts and restrict file operations within approved workspace roots.
- **Publication Sanitization**: `scripts/check-publication.py` scans source files and release archives for credentials, private keys, personal home paths, and private LAN endpoints.
