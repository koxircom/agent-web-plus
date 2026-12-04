import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true, moduleCache: false });
const {
  classifyWorkspaceForLsp,
  clearAllLearnedLspBlocks,
  clearLearnedLspBlock,
  evaluateDiagnosticsNoise,
  evaluateEffectiveLspDecision,
  recordLspOutcome,
  setGlobalLspPolicyEnabled,
  setWorkspaceLspOverride,
} = await jiti.import("./lsp-auto-policy.ts");

function makeTmpDir(prefix) {
  return mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("classifies Odoo projects without odoo-ls as degrade (disables pyright, keeps ruff)", () => {
  const dir = makeTmpDir("awp-lsp-odoo-");
  try {
    mkdirSync(path.join(dir, "addons", "sale_custom"), { recursive: true });
    writeFileSync(path.join(dir, "addons", "sale_custom", "__manifest__.py"), "{'name': 'Sale Custom'}\n");
    writeFileSync(path.join(dir, "pyproject.toml"), "[tool.ruff]\nline-length = 120\n");

    const cls = classifyWorkspaceForLsp(dir, { commandExists: (bin) => bin === "pyright-langserver" });
    assert.equal(cls.category, "odoo_without_odools");
    assert.equal(cls.decision, "degrade");
    assert.equal(cls.recommendedHookMode, "disabled");
    assert.ok(cls.disabledServers.includes("pyright"));
    assert.ok(cls.keepStaticAnalyzers.includes("ruff"));

    const eff = evaluateEffectiveLspDecision({ cwd: dir, serverId: "pyright", agentDir: dir, commandExists: () => true });
    assert.equal(eff.allowed, false);
    assert.equal(eff.source, "workspace_rule");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("classifies Odoo projects with odools.toml + odoo-ls as enable odoo-ls only", () => {
  const dir = makeTmpDir("awp-lsp-odools-");
  try {
    writeFileSync(path.join(dir, "__manifest__.py"), "{}\n");
    writeFileSync(path.join(dir, "odools.toml"), "[[config]]\n");

    const cls = classifyWorkspaceForLsp(dir, { commandExists: (bin) => bin === "odoo-ls" || bin === "pyright-langserver" });
    assert.equal(cls.category, "odoo_with_odools");
    assert.equal(cls.decision, "enable");
    assert.deepEqual(cls.recommendedServers, ["odoo-ls"]);
    assert.ok(cls.disabledServers.includes("pyright"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("classifies docs/ops and umbrella parent directories as auto-disable", () => {
  const docsDir = makeTmpDir("awp-lsp-docs-");
  const umbrellaDir = makeTmpDir("awp-lsp-umbrella-");
  try {
    writeFileSync(path.join(docsDir, "mkdocs.yml"), "site_name: Notes\n");
    writeFileSync(path.join(docsDir, "README.md"), "# Notes\n");
    const docsCls = classifyWorkspaceForLsp(docsDir, { commandExists: () => true });
    assert.equal(docsCls.category, "docs_or_ops");
    assert.equal(docsCls.decision, "disable");

    mkdirSync(path.join(umbrellaDir, "repo-a"), { recursive: true });
    mkdirSync(path.join(umbrellaDir, "repo-b"), { recursive: true });
    writeFileSync(path.join(umbrellaDir, "repo-a", "package.json"), "{}");
    writeFileSync(path.join(umbrellaDir, "repo-b", "pyproject.toml"), "");
    const umbCls = classifyWorkspaceForLsp(umbrellaDir, { commandExists: () => true });
    assert.equal(umbCls.category, "umbrella_workspace");
    assert.equal(umbCls.decision, "disable");
  } finally {
    rmSync(docsDir, { recursive: true, force: true });
    rmSync(umbrellaDir, { recursive: true, force: true });
  }
});

test("enables typed TypeScript project only when binary exists and skips when binary missing", () => {
  const dir = makeTmpDir("awp-lsp-ts-");
  try {
    writeFileSync(path.join(dir, "tsconfig.json"), "{}");
    const enabled = classifyWorkspaceForLsp(dir, { commandExists: (bin) => bin === "typescript-language-server" });
    assert.equal(enabled.category, "typed_code_project");
    assert.equal(enabled.decision, "enable");
    assert.equal(enabled.recommendedHookMode, "agent_end");

    const disabled = classifyWorkspaceForLsp(dir, { commandExists: () => false });
    assert.equal(disabled.category, "typed_code_project");
    assert.equal(disabled.decision, "disable");
    assert.equal(disabled.missingBinaries[0]?.binary, "typescript-language-server");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("self-learning circuit breaker auto-disables on ENOENT (1x), consecutive timeout/crash (2x), and false-positive noise, and supports recovery + manual overrides", () => {
  const agentDir = makeTmpDir("awp-lsp-agent-");
  const projTs = path.join(agentDir, "ts-app");
  const projPy = path.join(agentDir, "py-app");
  mkdirSync(projTs, { recursive: true });
  mkdirSync(projPy, { recursive: true });
  writeFileSync(path.join(projTs, "tsconfig.json"), "{}");
  writeFileSync(path.join(projPy, "pyproject.toml"), "[project]\nname='x'\n");

  try {
    // 1) Binary missing blocks immediately (1 failure)
    const rMissing = recordLspOutcome({ cwd: projTs, serverId: "typescript", outcome: "binary_missing", message: "ENOENT" }, agentDir);
    assert.equal(rMissing.autoDisabled, true);
    let effTs = evaluateEffectiveLspDecision({ cwd: projTs, serverId: "typescript", agentDir, commandExists: () => true });
    assert.equal(effTs.allowed, false);
    assert.equal(effTs.source, "learned_block");

    // Manual clear restores auto eligibility
    clearLearnedLspBlock(rMissing.block.key, agentDir);
    effTs = evaluateEffectiveLspDecision({ cwd: projTs, serverId: "typescript", agentDir, commandExists: () => true });
    assert.equal(effTs.allowed, true);

    // 2) Two consecutive timeouts trigger block
    const t1 = recordLspOutcome({ cwd: projTs, serverId: "typescript", outcome: "timeout", message: "timed out 1" }, agentDir);
    assert.equal(t1.autoDisabled, false);
    const t2 = recordLspOutcome({ cwd: projTs, serverId: "typescript", outcome: "timeout", message: "timed out 2" }, agentDir);
    assert.equal(t2.autoDisabled, true);

    // 3) High false-positive noise evaluation (e.g. odoo import noise on standard pyright)
    const noisyDiags = Array.from({ length: 12 }, (_, idx) => ({
      severity: 1,
      code: "reportMissingImports",
      message: `Import "odoo.addons.sale_${idx}" could not be resolved`,
    }));
    const noiseEval = evaluateDiagnosticsNoise(noisyDiags);
    assert.equal(noiseEval.isHighNoise, true);
    const n1 = recordLspOutcome({ cwd: projPy, serverId: "pyright", outcome: "ok", diagnostics: noisyDiags }, agentDir);
    assert.equal(n1.autoDisabled, true);
    const effPy = evaluateEffectiveLspDecision({ cwd: projPy, serverId: "pyright", agentDir, commandExists: () => true });
    assert.equal(effPy.allowed, false);
    assert.equal(effPy.source, "learned_block");

    // 4) Force enable overrides learned block; force disable overrides auto enable
    setWorkspaceLspOverride(projPy, "force_enable", agentDir);
    assert.equal(evaluateEffectiveLspDecision({ cwd: projPy, serverId: "pyright", agentDir, commandExists: () => true }).allowed, true);

    setWorkspaceLspOverride(projTs, "force_disable", agentDir);
    assert.equal(evaluateEffectiveLspDecision({ cwd: projTs, serverId: "typescript", agentDir, commandExists: () => true }).allowed, false);

    // 5) Readonly session & global disable & clearAll
    setWorkspaceLspOverride(projPy, "auto", agentDir);
    clearAllLearnedLspBlocks(agentDir);
    assert.equal(evaluateEffectiveLspDecision({ cwd: projPy, serverId: "pyright", agentDir, readOnlySession: true, commandExists: () => true }).allowed, false);
    setGlobalLspPolicyEnabled(false, agentDir);
    assert.equal(evaluateEffectiveLspDecision({ cwd: projPy, serverId: "pyright", agentDir, commandExists: () => true }).source, "global_disabled");
  } finally {
    rmSync(agentDir, { recursive: true, force: true });
  }
});
