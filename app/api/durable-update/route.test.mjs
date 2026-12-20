import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const tmpAgentDir = fs.mkdtempSync(path.join(os.tmpdir(), "awp-dur-upd-route-"));
const prevSkip = process.env.PI_WEB_SKIP_VERSION_CHECK;
const prevAgentDir = process.env.PI_CODING_AGENT_DIR;
process.env.PI_WEB_SKIP_VERSION_CHECK = "1";
process.env.PI_CODING_AGENT_DIR = tmpAgentDir;

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { GET } = await jiti.import("./route.ts");

test("GET /api/durable-update returns installedVersion and sidecarVersion with no-store", async (t) => {
  t.after(() => {
    fs.rmSync(tmpAgentDir, { recursive: true, force: true });
    if (prevSkip === undefined) delete process.env.PI_WEB_SKIP_VERSION_CHECK;
    else process.env.PI_WEB_SKIP_VERSION_CHECK = prevSkip;
    if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
  });

  fs.mkdirSync(path.join(tmpAgentDir, "durable"), { recursive: true });
  fs.writeFileSync(
    path.join(tmpAgentDir, "durable", "worker-runtime.json"),
    JSON.stringify({ durableVersion: "1.7.0" }),
    "utf8",
  );

  const res = await GET(new Request("http://127.0.0.1:30141/api/durable-update"));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const json = await res.json();
  assert.equal(json.sidecarVersion, "1.7.0");
  assert.equal(json.updateAvailable, false);
});
