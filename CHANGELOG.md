# Changelog

All notable changes to Agent Web Plus (AWP) are documented in this file.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and Semantic Versioning.

## [1.7.3] - 2026-11-28

### Added
- **Health check endpoint**: Added `GET /api/health` returning minimal public liveness JSON (`ok`, `status`, `version`, `uptimeSeconds`) plus auth-protected `GET /api/health?detail=1` reporting writable agent storage checks, SDK versions, and active session/terminal counts without leaking host paths.
- **Version sync & quality gates**: Added `scripts/check-version-sync.cjs` (`npm run check:version`), `npm run typecheck`, unit tests for `/api/health` and version sync, and `docs/ci/ci.yml.example`.
- **3-viewport layout regression script**: Added `e2e/responsive-alignment.mjs` asserting zero horizontal overflow and sibling button height/baseline alignment across `375x812`, `768x1024`, and `1440x900`.
- **Governance & Docker distribution templates**: Added `CHANGELOG.md`, `CONTRIBUTING.md`, `SECURITY.md`, `docs/AWP_MATURITY_ROADMAP.md`, and generic `deployment/docker/Dockerfile` + `docker-compose.example.yml`.

### Fixed
- **ESLint exclusion scope**: Updated `eslint.config.mjs` to exclude generated bundles and vendored PDF/font assets so targeted and repository lint checks complete predictably.
- **Built-in Tools chips & topbar button alignment**: Converted Settings › General `.settings-builtin-tools` from a wrapping segmented capsule into clean uniform-height rounded chips (`min-height: 28px`) to eliminate mobile wrap borders and desktop trailing empty borders; aligned `renderMainFileToggle` height (`100%`) with sibling topbar controls.

### Removed
- Cleaned up 8 unreferenced legacy `public/.stage-*-assets` directories.

## [1.7.2] - 2026-11-28

### Added
- **Upstream `pi-web` v0.20.0 parity batch**: Ported global HTTP proxy settings UI (`/api/http-proxy`), built-in tools granularity toggles (`builtinTools` in `/api/tools/settings`), Pi 1.6.1+ transcript notices toggles (`/api/notices` and inline notice rendering), and the lazy-loaded read-only `DebugPanel` (`/api/agent/debug` with isolated `components/debug-messages.ts` i18n bundle).

## [1.7.1] - 2026-11-28

### Added
- Ported initial upstream `pi-web` v0.20.0 improvements and AWP compatibility polish on the `1.7.x` baseline.

## [1.7.0] - 2026-11-28

### Changed
- Upgraded `@earendil-works/pi-ai`, `@earendil-works/pi-agent-core`, `@earendil-works/pi-coding-agent`, and `@earendil-works/pi-tui` to `1.7.0`.
- Aligned AWP application version baseline to `1.7.0` and fixed Windows desktop Codex bridge `projectKey` listing metadata.
