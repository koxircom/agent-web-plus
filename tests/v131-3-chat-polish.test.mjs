import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const root = fileURLToPath(new URL("..", import.meta.url));
const cssStub = path.join(root, "components/NativeTurnUsage.tsx");
const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
  alias: {
    "@": root,
    "./NativeTurnUsage.css": cssStub,
  },
});

const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const {
  TOPBAR_GIT_VISIBLE_STORAGE_KEY,
  loadTopbarGitVisible,
  saveTopbarGitVisible,
} = await jiti.import("../lib/topbar-git-state.ts");
const { readBootstrapModelNames } = await jiti.import("../lib/model-names-bootstrap.ts");
const { NativeTurnUsage } = await jiti.import("../components/NativeTurnUsage.tsx");

test("loadTopbarGitVisible defaults to false and persists explicit toggles", () => {
  const store = new Map();
  const storage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
  };

  assert.equal(loadTopbarGitVisible(null), false);
  assert.equal(loadTopbarGitVisible(storage), false);

  saveTopbarGitVisible(true, storage);
  assert.equal(store.get(TOPBAR_GIT_VISIBLE_STORAGE_KEY), "true");
  assert.equal(loadTopbarGitVisible(storage), true);

  saveTopbarGitVisible(false, storage);
  assert.equal(loadTopbarGitVisible(storage), false);

  const throwingStorage = {
    getItem: () => {
      throw new Error("denied");
    },
    setItem: () => {
      throw new Error("quota");
    },
  };
  assert.equal(loadTopbarGitVisible(throwingStorage), false);
  assert.doesNotThrow(() => saveTopbarGitVisible(true, throwingStorage));
});

test("readBootstrapModelNames extracts custom provider display names from models.json safely", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "awp-bootstrap-models-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const modelsPath = path.join(dir, "models.json");
  writeFileSync(
    modelsPath,
    `// comment with trailing comma\n{\n  "providers": {\n    "workbuddy2api": {\n      "models": [\n        { "id": "deepseek-v4.1-flash", "name": "  Deepseek-V4.1-Flash (x0.00)  " },\n        { "id": "empty-name", "name": "   " },\n      ]\n    },\n  }\n}\n`,
    "utf8",
  );

  const names = readBootstrapModelNames(modelsPath);
  assert.equal(names["workbuddy2api:deepseek-v4.1-flash"], "Deepseek-V4.1-Flash (x0.00)");
  assert.equal("workbuddy2api:empty-name" in names, false);

  const brokenPath = path.join(dir, "broken.json");
  writeFileSync(brokenPath, "{invalid json", "utf8");
  assert.doesNotThrow(() => readBootstrapModelNames(brokenPath));
});

test("GitDeliveryPanel accent primary actions use --accent-contrast and muted split toggle", () => {
  const src = readFileSync(path.join(root, "components/GitDeliveryPanel.tsx"), "utf8");
  assert.doesNotMatch(src, /background:\s*["']var\(--accent\)["'][^}]*color:\s*["']#fff["']/);
  assert.doesNotMatch(src, /background:[^,\n]*var\(--accent\)[^}]*#fff/);
  assert.match(src, /background:\s*quickAction\.disabled\s*\?\s*"transparent"\s*:\s*"var\(--accent\)",\s*color:\s*quickAction\.disabled\s*\?\s*"var\(--text-dim\)"\s*:\s*"var\(--accent-contrast\)"/);
  assert.match(src, /border:\s*"1px solid var\(--accent\)",\s*background:\s*"var\(--accent\)",\s*color:\s*"var\(--accent-contrast\)"/);
});

test("NativeTurnUsage hides $0.0000 in inline trigger while keeping nonzero costs", () => {
  const zeroCostHtml = renderToStaticMarkup(
    React.createElement(NativeTurnUsage, {
      usage: {
        input: 48363,
        output: 85,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 48448,
        cost: 0,
        stepCount: 2,
        toolStepCount: 1,
        model: "workbuddy2api/deepseek-v4.1-flash",
        lastStep: { input: 48363, output: 85, cacheRead: 0, cacheWrite: 0, cost: 0 },
        subagent: null,
        subagentIncomplete: false,
      },
    }),
  );
  assert.match(zeroCostHtml, /主会话 48,448 tokens · 2步/);
  assert.doesNotMatch(zeroCostHtml, /\$0\.0000/);

  const paidHtml = renderToStaticMarkup(
    React.createElement(NativeTurnUsage, {
      usage: {
        input: 250,
        output: 698,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 948,
        cost: 0.0806,
        stepCount: 2,
        toolStepCount: 1,
        model: "openai/gpt-5",
        lastStep: null,
        subagent: null,
        subagentIncomplete: false,
      },
    }),
  );
  assert.match(paidHtml, /\$0\.0806/);
});

test("useChatInputUndoAndEffects splits provider:modelId keys in fallback modelOptions", () => {
  const src = readFileSync(path.join(root, "components/chat-input/useChatInputUndoAndEffects.ts"), "utf8");
  assert.match(src, /const sep = key\.indexOf\(":"\)/);
  assert.match(src, /provider:\s*sep > 0 \? key\.slice\(0, sep\)/);
  assert.match(src, /modelId:\s*sep > 0 \? key\.slice\(sep \+ 1\)/);
});
