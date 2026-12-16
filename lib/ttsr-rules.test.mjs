import { test } from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true });
const mod = jiti("./ttsr-rules.ts");

test("compileSafeRegex rejects ReDoS backtracking patterns and accepts safe rules", () => {
  assert.equal(mod.compileSafeRegex("(a+)+b"), null);
  assert.ok(mod.compileSafeRegex("sk-[A-Za-z0-9]{16,}") instanceof RegExp);
});

test("TtsrRuleEngine intercepts once per rule and respects tool path globs", () => {
  const customStreamRule = {
    id: "custom-no-sync-fs",
    name: "Avoid writeFileSync",
    pattern: "fs\\.writeFileSync",
    scope: ["text"],
    interruptMode: "always",
    reminder: "Use async fs/promises",
    enabled: true,
  };
  const engine = new mod.TtsrRuleEngine([...mod.BUILTIN_TTSR_RULES, customStreamRule], {
    globalInterruptMode: "always",
  });

  // Streaming prose match triggers interrupt once
  const first = engine.checkDelta("fs.writeFileSync('a.txt', 'hi')", {
    source: "text",
    streamKey: "msg-1",
  });
  assert.equal(first.length, 1);
  assert.equal(first[0].rule.id, "custom-no-sync-fs");
  assert.equal(first[0].interrupt, true);

  // Single-fire per session: second occurrence does not re-trigger same rule
  const second = engine.checkDelta("fs.writeFileSync('b.txt', 'ok')", {
    source: "text",
    streamKey: "msg-2",
  });
  assert.equal(second.length, 0);

  // Builtin secret guard matches write tool once
  const writeHit = engine.checkSnapshot("const k = 'sk-proj-abcdefghijklmnopqrstuvwxyz1234';", {
    source: "tool",
    toolName: "write",
    filePaths: ["src/config.ts"],
  });
  assert.ok(writeHit.some((h) => h.rule.id === "enterprise-secret-leak"));

  // Builtin destructive shell guard matches real root recursive deletion
  const bashHit = engine.checkSnapshot("rm -rf /", {
    source: "tool",
    toolName: "bash",
  });
  assert.ok(bashHit.some((h) => h.rule.id === "enterprise-destructive-shell-guard"));

  const bashRootGlobHit = engine.checkSnapshot("rm -rf /*", {
    source: "tool",
    toolName: "bash",
  });
  assert.ok(bashRootGlobHit.some((h) => h.rule.id === "enterprise-destructive-shell-guard"));

  // Safe file deletions under absolute paths must NEVER trigger root guard
  for (const safeCmd of [
    "rm -f /volume5/docker2/pi-agent-awp-test/agent-web-plus/tmp-dsml-verify.mjs",
    "rm -rf /tmp/awp-build-cache",
    "rm -f /",
  ]) {
    const safeHit = engine.checkSnapshot(safeCmd, {
      source: "tool",
      toolName: "bash",
    });
    assert.equal(
      safeHit.some((h) => h.rule.id === "enterprise-destructive-shell-guard"),
      false,
      `safe command must not trigger destructive shell guard: ${safeCmd}`,
    );
  }
});
