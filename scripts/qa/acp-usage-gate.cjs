"use strict";

const { spawnSync } = require("node:child_process");
const path = require("node:path");

const root = path.resolve(__dirname, "../..");

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--base-url" && i + 1 < argv.length) opts.baseUrl = argv[++i];
    else if (arg === "--session" && i + 1 < argv.length) opts.session = argv[++i];
    else if (arg === "--cookie" && i + 1 < argv.length) opts.cookie = argv[++i];
  }
  return opts;
}

const TEST_FILES = [
  "lib/session-stats.test.mjs",
  "lib/execution-engines/acp-full-protocol.test.mjs",
  "lib/execution-engines/acp-session-journal.test.mjs",
  "lib/execution-engines/acp-projection.test.mjs",
  "lib/execution-engines/acp-model-isolation.test.mjs",
  "lib/execution-engines/acp-config-options.test.mjs",
  "lib/execution-engines/acp-mcp-forwarder.test.mjs",
];

async function checkLiveSession(opts) {
  if (!opts.baseUrl || !opts.session) return;
  const base = String(opts.baseUrl).replace(/\/+$/, "");
  const headers = { Accept: "application/json" };
  if (opts.cookie) headers.Cookie = opts.cookie;
  const url = `${base}/api/sessions/${encodeURIComponent(opts.session)}`;
  const res = await fetch(url, { headers, cache: "no-store" });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`[acp-usage-gate] Live session API ${url} returned ${res.status}: ${text.slice(0, 200)}`);
  }
  const data = JSON.parse(text);
  const statsTokens = data?.stats?.tokens?.total ?? 0;
  const statsCost = data?.stats?.cost ?? 0;
  const usageTokens = data?.usage?.tokens?.total ?? 0;
  if (!(statsTokens > 0) || !(statsCost > 0) || !(usageTokens > 0)) {
    throw new Error(
      `[acp-usage-gate] Live ACP usage/cost check failed: statsTokens=${statsTokens}, statsCost=${statsCost}, usageTokens=${usageTokens}`,
    );
  }
  console.log(
    JSON.stringify({
      status: "live-session-passed",
      session: opts.session,
      statsTokens,
      statsCost,
      usageTokens,
    }),
  );
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const res = spawnSync(
    process.execPath,
    ["--test", "--test-timeout=30000", ...TEST_FILES],
    { cwd: root, stdio: "inherit", shell: false },
  );
  if (res.error) throw res.error;
  if (res.status !== 0) {
    process.exit(res.status || 1);
  }
  await checkLiveSession(opts);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
