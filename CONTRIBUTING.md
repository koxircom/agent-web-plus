# Contributing to Agent Web Plus (AWP)

Thank you for contributing to Agent Web Plus! Please follow these engineering and UI standards before opening a pull request.

## Prerequisites

- Node.js `>= 22.19.0`
- Python 3.8+ (used by `scripts/check-publication.py` and `scripts/qa/release-gate.cjs`)

## Local Development

```bash
npm ci
npm run dev
```

Never run `npm run build` while a `next dev` server is running in the same directory; `.next` build artifacts will conflict with active dev graphs.

## Required Quality Gates

Run these checks before submitting changes:

```bash
npm run typecheck
npm run check:version
node scripts/check-sdk-baseline.cjs
npx eslint <changed-files>
npm run check:publication
npm run build
```

## UI Alignment & Three-Viewport Rule

1. **Aligned button groups**: Sibling buttons in toolbars, headers, footers, modal action bars, and chip groups must share consistent height, padding, typography, border radius, and Flex/Grid baseline alignment.
2. **Three-viewport verification**: Verify visual layout and zero horizontal overflow (`scrollWidth <= innerWidth`) across mobile (`375x812`), tablet (`768x1024`), and desktop (`1440x900`) viewports (see `e2e/responsive-alignment.mjs`).

## Version & Security Hygiene

- Bump the user-visible version consistently across `package.json`, `enhancements/modules/manifest.json`, `CHANGELOG.md`, and `docs/releases/v<version>.md`.
- Never commit secrets, credentials, personal home-directory paths, or internal network endpoints. Run `npm run check:publication` before pushing.
