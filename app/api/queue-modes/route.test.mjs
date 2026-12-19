import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const agentDir = await mkdtemp(path.join(os.tmpdir(), "pi-web-queue-modes-route-"));
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
process.env.PI_CODING_AGENT_DIR = agentDir;
test.after(async () => {
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  await rm(agentDir, { recursive: true, force: true });
});

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  interopDefault: true,
  moduleCache: false,
});
const { GET, PUT } = await jiti.import("./route.ts");
const settingsPath = path.join(agentDir, "settings.json");
const DEFAULTS = { steeringMode: "one-at-a-time", followUpMode: "one-at-a-time" };

function put(body, headers = { host: "localhost", "Content-Type": "application/json" }) {
  return PUT(new Request("http://localhost/api/queue-modes", {
    method: "PUT",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  }));
}

test("queue-modes reads defaults, updates settings.json and rejects invalid inputs", async () => {
  await rm(settingsPath, { force: true });
  assert.deepEqual(await (await GET()).json(), DEFAULTS);
  await writeFile(settingsPath, JSON.stringify({ defaultModel: "m" }));
  const all = await put({ steeringMode: "all" });
  assert.equal(all.status, 200);
  assert.deepEqual(await all.json(), { ...DEFAULTS, steeringMode: "all" });
  assert.deepEqual(await (await put({ followUpMode: "all" })).json(), { steeringMode: "all", followUpMode: "all" });
  assert.deepEqual(await (await put({ steeringMode: "one-at-a-time" })).json(), { ...DEFAULTS, followUpMode: "all" });
  assert.equal((await put({ steeringMode: "bad" })).status, 400);
  assert.equal((await put({})).status, 400);
  assert.equal((await put({ steeringMode: "all" }, { host: "localhost", "Content-Type": "text/plain" })).status, 415);
  assert.equal((await put({ steeringMode: "all" }, { host: "localhost", origin: "https://evil.example", "Content-Type": "application/json" })).status, 403);
  await rm(settingsPath, { force: true });
});
