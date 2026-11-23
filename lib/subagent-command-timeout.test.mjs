import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { createProjectCommandBashExtension } = await jiti.import("./project-command-env.ts");
const { subagentDefaultBashTimeoutSeconds } = await jiti.import("./subagent-runtime.ts");

async function toolWithFallback(seconds) {
  let tool;
  const extension = createProjectCommandBashExtension({
    cwd: "/workspace/work",
    settings: { getShellCommandPrefix: () => undefined, getShellPath: () => undefined },
    defaultTimeoutSeconds: seconds,
  });
  await extension.factory({ registerTool(value) { tool = value; } });
  return tool;
}

test("subagents use the standard default while honoring a valid configured fallback", () => {
  assert.equal(subagentDefaultBashTimeoutSeconds({}), 60);
  assert.equal(subagentDefaultBashTimeoutSeconds({ PI_DEFAULT_BASH_TIMEOUT: "90" }), 90);
  for (const value of ["0", "-1", "NaN", "Infinity"]) {
    assert.equal(subagentDefaultBashTimeoutSeconds({ PI_DEFAULT_BASH_TIMEOUT: value }), 60);
  }
  const runtime = readFileSync(new URL("./subagent-runtime.ts", import.meta.url), "utf8");
  assert.match(runtime, /createProjectCommandBashExtension\(\{\s*cwd: childCwd,\s*settings: settingsManager,\s*defaultTimeoutSeconds: subagentDefaultBashTimeoutSeconds\(\)/);
});

test("omitted child bash timeout stops only the test command at its configured fixed deadline", { timeout: 5000, skip: process.platform !== "linux" }, async () => {
  const dir = mkdtempSync("/workspace/work/tmp/awp-subagent-wait-20261109/timeout-test-");
  try {
    const pidFile = join(dir, "pid");
    const program = `require('node:fs').writeFileSync(${JSON.stringify(pidFile)},String(process.pid));setTimeout(()=>{},5000)`;
    const tool = await toolWithFallback(0.5);
    assert.match(tool.description, /fixed 0\.5s wall-clock timeout/);
    await assert.rejects(tool.execute("call", { command: `node -e ${JSON.stringify(program)}` }), /timed out after 0\.5 seconds/);
    assert.ok(existsSync(pidFile), "the intended child must actually have started");
    const pid = Number(readFileSync(pidFile, "utf8"));
    assert.ok(Number.isInteger(pid) && pid > 0);
    let alive = false;
    try {
      process.kill(pid, 0);
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1];
      alive = !stat.startsWith("Z ");
    } catch (error) {
      if (error?.code !== "ESRCH" && error?.code !== "ENOENT") throw error;
    }
    assert.equal(alive, false, "deadline must not leave the test child running");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an explicit child bash timeout is preserved rather than replaced by the fallback", { timeout: 5000, skip: process.platform !== "linux" }, async () => {
  const tool = await toolWithFallback(0.1);
  const result = await tool.execute("call", { command: `node -e "setTimeout(()=>console.log('finished'),350)"`, timeout: 2 });
  assert.match(result.content[0].text, /finished/);
});
