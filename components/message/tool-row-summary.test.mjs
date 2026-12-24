import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const {
  formatToolRowStats,
  getToolRowDisplayPath,
  sanitizeToolRowText,
  summarizeToolRow,
} = await jiti.import("./tool-row-summary.ts");

const messages = {
  "chat.toolRow.command": "运行命令",
  "chat.toolRow.read": "读取",
  "chat.toolRow.write": "写入",
  "chat.toolRow.create": "创建",
  "chat.toolRow.edit": "编辑",
  "chat.toolRow.delete": "删除",
  "chat.toolRow.search": "搜索",
  "chat.toolRow.subagent": "执行子任务",
  "chat.toolRow.generic": "调用工具",
};
const t = (key, params = {}) =>
  Object.entries(params).reduce((text, [name, value]) => text.replace(`{${name}}`, String(value)), messages[key] ?? key);

test("summarizes bash commands using only the first line and truncates long input", () => {
  const summary = summarizeToolRow(
    { toolName: "bash", input: { command: "npm test\nrm -rf /tmp/never-shown" } },
    undefined,
    t,
  );
  assert.deepEqual(summary, {
    kind: "command",
    action: "运行命令",
    target: "npm test",
    stats: null,
  });

  const long = summarizeToolRow(
    { toolName: "bash", input: { command: `echo ${"x".repeat(300)}` } },
    undefined,
    t,
  );
  assert.ok(Array.from(long.target).length <= 88);
  assert.match(long.target, /…$/);
});

test("masks credentials in command summaries", () => {
  const command = "API_KEY=supersecret curl -H 'Authorization: Bearer abcdef123456' https://user:pass@example.com";
  const summary = summarizeToolRow({ toolName: "bash", input: { command } }, undefined, t);
  assert.doesNotMatch(summary.target, /supersecret|abcdef123456|user:pass/);
  assert.match(summary.target, /API_KEY=\[redacted\]/);
  assert.match(summary.target, /Bearer \[redacted\]/);
  assert.match(summary.target, /user:\[redacted\]@/);
  assert.equal(sanitizeToolRowText("sk-1234567890abcdef"), "[redacted]");
});

test("summarizes read and search tools with safe file basenames and search terms", () => {
  const readPosix = summarizeToolRow({ toolName: "read", input: { path: "/repo/src/foo.ts" } }, undefined, t);
  assert.deepEqual(readPosix, { kind: "read", action: "读取", target: "foo.ts", stats: null });
  assert.equal(getToolRowDisplayPath("C:\\work\\project\\bar.mjs"), "bar.mjs");

  const search = summarizeToolRow(
    { toolName: "grep", input: { pattern: "accept_04", path: "/repo/src" } },
    undefined,
    t,
  );
  assert.deepEqual(search, { kind: "search", action: "搜索", target: "accept_04", stats: null });
});

test("edit and write summaries derive line stats from result diffs or input", () => {
  const diff = [
    "--- a/screen-state.ts",
    "+++ b/screen-state.ts",
    "@@ -1,2 +1,3 @@",
    "-old",
    "+new",
    "+extra",
  ].join("\n");
  const edited = summarizeToolRow(
    { toolName: "edit", input: { filePath: "/repo/ui/screen-state.ts" } },
    { role: "toolResult", toolCallId: "e1", content: [], details: { diff } },
    t,
  );
  assert.equal(edited.kind, "write");
  assert.equal(edited.action, "编辑");
  assert.equal(edited.target, "screen-state.ts");
  assert.deepEqual(edited.stats, { additions: 2, deletions: 1 });
  assert.equal(formatToolRowStats(edited.stats), "+2 -1");

  const inputStats = summarizeToolRow(
    { toolName: "edit", input: { path: "src/a.ts", oldText: "one\ntwo", newText: "one\nthree\nfour" } },
    undefined,
    t,
  );
  assert.deepEqual(inputStats.stats, { additions: 3, deletions: 2 });

  const written = summarizeToolRow(
    { toolName: "write", input: { path: "src/new.ts", content: "a\nb\nc\n" } },
    undefined,
    t,
  );
  assert.equal(written.action, "写入");
  assert.equal(written.target, "new.ts");
  assert.deepEqual(written.stats, { additions: 3, deletions: 0 });

  const created = summarizeToolRow(
    { toolName: "create_file", input: { path: "src/bar.mjs", content: "export {};\n" } },
    undefined,
    t,
  );
  assert.equal(created.action, "创建");
  assert.equal(created.target, "bar.mjs");
});

test("apply_patch summaries infer operation, multi-file target, and patch stats", () => {
  const patch = [
    "*** Begin Patch",
    "*** Add File: verify_pi_mcp_bridge.mjs",
    "+line one",
    "+line two",
    "*** End Patch",
  ].join("\n");
  const added = summarizeToolRow(
    { toolName: "apply_patch", input: { input: patch } },
    undefined,
    t,
  );
  assert.equal(added.action, "创建");
  assert.equal(added.target, "verify_pi_mcp_bridge.mjs");
  assert.deepEqual(added.stats, { additions: 2, deletions: 0 });

  const multi = summarizeToolRow(
    {
      toolName: "apply_patch",
      input: {
        input: [
          "*** Begin Patch",
          "*** Update File: src/a.ts",
          "-old",
          "+new",
          "*** Update File: src/b.ts",
          "-x",
          "+y",
          "*** End Patch",
        ].join("\n"),
      },
    },
    undefined,
    t,
  );
  assert.equal(multi.action, "编辑");
  assert.equal(multi.target, "a.ts +1");
  assert.deepEqual(multi.stats, { additions: 2, deletions: 2 });
});

test("subagent summaries show description without leaking the prompt", () => {
  const summary = summarizeToolRow(
    {
      toolName: "Agent",
      input: {
        subagent_type: "Explore",
        description: "Find parser",
        prompt: "secret prompt payload that must stay collapsed",
      },
    },
    undefined,
    t,
  );
  assert.deepEqual(summary, { kind: "subagent", action: "执行子任务", target: "Find parser", stats: null });
  assert.doesNotMatch(JSON.stringify(summary), /secret prompt/);
});

test("handles malformed or missing input and unknown tools without throwing", () => {
  for (const input of [undefined, null, [], "text", 42]) {
    const summary = summarizeToolRow({ toolName: "unknown_sensitive_name", input }, undefined, t);
    assert.deepEqual(summary, { kind: "generic", action: "调用工具", target: "", stats: null });
  }
  const missing = summarizeToolRow({ toolName: "", input: null }, undefined, t);
  assert.equal(missing.action, "调用工具");
  const brokenEdit = summarizeToolRow({ toolName: "edit", input: [] }, undefined, t);
  assert.equal(brokenEdit.action, "编辑");
  assert.equal(brokenEdit.target, "");
  assert.equal(brokenEdit.stats, null);
});

test("does not expose streamed rawInput buffers in row summaries", () => {
  const summary = summarizeToolRow(
    {
      toolName: "write",
      input: {},
      rawInput: '{"path":"/tmp/secret.mjs","content":"streamed-secret-fragment',
    },
    undefined,
    t,
  );
  assert.equal(summary.target, "");
  assert.doesNotMatch(JSON.stringify(summary), /secret|streamed/);
});
