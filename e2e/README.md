# CI and browser regression tests

Adapted from @Nuctori's CI/E2E proposal in #617 and #599. The performance
scanner, reverse reader, sidebar changes, and timing benchmarks are not included.

```sh
npm ci
npx playwright install chromium
npm run test:e2e
```

The script starts and stops its own Turbopack dev server on an available
loopback port. Run it in a checkout without an active dev server; Next.js
shares `.next/dev/lock` within a checkout. All fixtures are created before
startup in a temporary `PI_CODING_AGENT_DIR` and removed on completion.
No model credentials or existing Pi sessions are needed.

CI runs lint, type checking, and unit tests in one job. A separate job builds
the application in a clean checkout and runs the same browser tests with
`E2E_SERVER_MODE=start` against `next start`. Do not build in a checkout used
for development.

Coverage:

- A 5,000-message session opens with exactly the last 50 entries, bounded
  detail/context responses, and no browser errors.
- Desktop and mobile scrolling load two consecutive older pages. Each response
  has the expected IDs, no gaps or duplicates, and the messages appear once in
  the chat. A small session checks pagination through the root.
- Branch context follows the selected leaf and excludes the other branch.
- Markdown, code blocks, and real tool-call/tool-result blocks render.
- Chat width and font size persist, existing drafts resize, and short settings
  panels keep every language option reachable on desktop and mobile.
- Unknown sessions and paths outside the fixture project are rejected.
- A local extension checks dialog keyboard navigation, Esc cancellation,
  collapse/expand draft preservation, countdown display, and server-side expiry.

Model prompts, live model streaming, and agent execution are outside this suite.
Failures save a screenshot, Playwright trace, and server log under
`test-results/e2e/`; CI uploads that directory. Open a trace with
`npx playwright show-trace test-results/e2e/trace.zip`.

## AWP v1.10.0 release gate (`npm run test:e2e:v110`)

Run `npm run test:e2e:v110` against a built checkout (`.next/BUILD_ID` via `next build`).
It boots an isolated `next start` server with temporary `PI_CODING_AGENT_DIR`,
a local mock HTTP MCP server, and a temporary Git workspace with two checkpointed
turns to verify in real headless Chromium:

- Lazy loading of `enh-chunk-settings-panel-*.js` only after opening Settings.
- `/durable` and `/swarm` slash completion plus bare `/swarm` opening `[data-swarm-panel]`.
- Swarm empty-state `待命`, board creation, `/api/events/multiplex` live sync, persistence, and restart recovery.
- Topbar `[data-terminal-trigger]` xterm output via `/api/events/multiplex` with zero batch polling.
- Durable Sidecar capabilities parity (`AGENTS.md`, `APPEND_SYSTEM.md`, skills, HTTP MCP) and Faux Provider execution.
- Atomic joint checkpoint rollback (files + conversation tree) and undo rollback.
