import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true, moduleCache: false });
const {
  AUTO_RECOVERY_TTL_MS,
  classifyWorkspaceForLsp,
  clearAllLearnedLspBlocks,
  clearCommandExistsCache,
  clearLearnedLspBlock,
  defaultCommandExists,
  evaluateDiagnosticsNoise,
  evaluateEffectiveLspDecision,
  loadLspAutoPolicyStore,
  recordLspOutcome,
  saveLspAutoPolicyStore,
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
    const bypassOn = evaluateEffectiveLspDecision({
      cwd: projPy,
      serverId: "pyright",
      agentDir,
      settingsHookMode: "agent_end",
      commandExists: () => true,
    });
    assert.equal(bypassOn.source, "policy_bypassed");
    assert.equal(bypassOn.allowed, true);
    assert.equal(bypassOn.effectiveHookMode, "agent_end");
    const bypassOff = evaluateEffectiveLspDecision({
      cwd: projPy,
      serverId: "pyright",
      agentDir,
      settingsHookMode: "disabled",
      commandExists: () => true,
    });
    assert.equal(bypassOff.source, "policy_bypassed");
    assert.equal(bypassOff.allowed, false);
  } finally {
    rmSync(agentDir, { recursive: true, force: true });
  }
});


test("detects custom Odoo addon layouts such as myaddons and odoo_addons", () => {
  const dir1 = makeTmpDir("awp-lsp-myaddons-");
  const dir2 = makeTmpDir("awp-lsp-odooaddons-");
  try {
    mkdirSync(path.join(dir1, "myaddons", "custom_mod"), { recursive: true });
    writeFileSync(path.join(dir1, "myaddons", "custom_mod", "__manifest__.py"), "{'name': 'Custom'}\n");
    const cls1 = classifyWorkspaceForLsp(dir1, { commandExists: () => true });
    assert.equal(cls1.category, "odoo_without_odools");
    assert.equal(cls1.decision, "degrade");
    assert.ok(cls1.signals.some((s) => s.includes("myaddons/custom_mod/__manifest__.py")));

    mkdirSync(path.join(dir2, "odoo_addons", "sale_ext"), { recursive: true });
    writeFileSync(path.join(dir2, "odoo_addons", "sale_ext", "__openerp__.py"), "{}\n");
    const cls2 = classifyWorkspaceForLsp(dir2, { commandExists: () => true });
    assert.equal(cls2.category, "odoo_without_odools");
  } finally {
    rmSync(dir1, { recursive: true, force: true });
    rmSync(dir2, { recursive: true, force: true });
  }
});

test("stabilizes fingerprint against unrelated files, enforces noise tiers, auto-recovers on fingerprint/TTL, and evaluates mixed repos accurately", () => {
  const agentDir = makeTmpDir("awp-lsp-v130-");
  const projMix = path.join(agentDir, "mixed-app");
  mkdirSync(projMix, { recursive: true });
  writeFileSync(path.join(projMix, "tsconfig.json"), "{}");
  writeFileSync(path.join(projMix, "pyproject.toml"), "[project]\nname='mix'\n");
  try {
    const c1 = classifyWorkspaceForLsp(projMix, { commandExists: () => true });
    writeFileSync(path.join(projMix, "notes.tmp.md"), "unrelated file change\n");
    const c2 = classifyWorkspaceForLsp(projMix, { commandExists: () => true });
    assert.equal(c1.fingerprint, c2.fingerprint);

    writeFileSync(path.join(projMix, "pyrightconfig.json"), '{"venvPath": "."}');
    const c3 = classifyWorkspaceForLsp(projMix, { commandExists: () => true });
    assert.notEqual(c1.fingerprint, c3.fingerprint);

    // Moderate noise: 12 errors with 67% noise -> isHighNoise=true, severeNoise=false -> 2nd hit trips
    const modDiags = [
      ...Array.from({ length: 8 }, () => ({ severity: 1, code: "reportMissingImports", message: "No module named foo" })),
      ...Array.from({ length: 4 }, () => ({ severity: 1, code: "TS2304", message: "Real type error" })),
    ];
    const evalMod = evaluateDiagnosticsNoise(modDiags);
    assert.equal(evalMod.isHighNoise, true);
    assert.equal(evalMod.severeNoise, false);
    const m1 = recordLspOutcome({ cwd: projMix, serverId: "pyright", outcome: "ok", diagnostics: modDiags }, agentDir);
    assert.equal(m1.autoDisabled, false);
    const m2 = recordLspOutcome({ cwd: projMix, serverId: "pyright", outcome: "ok", diagnostics: modDiags }, agentDir);
    assert.equal(m2.autoDisabled, true);

    // Mixed repo with ONLY pyright blocked remains allowed at workspace level while pyright itself is blocked
    const wsAfterPy = evaluateEffectiveLspDecision({ cwd: projMix, agentDir, commandExists: () => true });
    assert.equal(wsAfterPy.allowed, true);
    const pyAfterPy = evaluateEffectiveLspDecision({ cwd: projMix, serverId: "pyright", agentDir, commandExists: () => true });
    assert.equal(pyAfterPy.allowed, false);
    assert.equal(pyAfterPy.source, "learned_block");

    // Block typescript too -> now workspace-level returns learned_block because ALL recommended servers are blocked
    recordLspOutcome({ cwd: projMix, serverId: "typescript", outcome: "binary_missing", message: "ENOENT" }, agentDir);
    const wsAllBlocked = evaluateEffectiveLspDecision({ cwd: projMix, agentDir, commandExists: () => true });
    assert.equal(wsAllBlocked.allowed, false);
    assert.equal(wsAllBlocked.source, "learned_block");

    // 7-day TTL auto-recovery
    const nowAfter7d = Date.now() + AUTO_RECOVERY_TTL_MS + 1000;
    const recoveredTtl = evaluateEffectiveLspDecision({
      cwd: projMix,
      serverId: "pyright",
      agentDir,
      nowMs: nowAfter7d,
      commandExists: () => true,
    });
    assert.equal(recoveredTtl.allowed, true);
    assert.equal(recoveredTtl.autoRecovered, true);

    // Fingerprint change auto-recovery
    const store = loadLspAutoPolicyStore(agentDir);
    assert.ok(store.learnedBlocks[Object.keys(store.learnedBlocks)[0]]);
    writeFileSync(path.join(projMix, "tsconfig.json"), '{"compilerOptions":{"strict":true}}');
    const recoveredFp = evaluateEffectiveLspDecision({
      cwd: projMix,
      serverId: "typescript",
      agentDir,
      commandExists: () => true,
    });
    assert.equal(recoveredFp.allowed, true);
    assert.equal(recoveredFp.autoRecovered, true);
  } finally {
    rmSync(agentDir, { recursive: true, force: true });
  }
});

test("caches commandExists lookups until cleared", () => {
  clearCommandExistsCache();
  const res1 = defaultCommandExists("node");
  const res2 = defaultCommandExists("node");
  assert.equal(res1, true);
  assert.equal(res2, true);
  assert.equal(defaultCommandExists("definitely-not-a-real-binary-xyz-123"), false);
  clearCommandExistsCache();
});

test("discovers binaries installed in persistent <agentDir>/bin even when absent from system PATH and patches pi-lsp-extension cleanly", async () => {
  const { getLspToolchainStatus, invalidateLspToolchainCache } = await jiti.import("./lsp-toolchain.ts");
  const {
    patchFormatterOrAnalyzerSource,
    patchLspCoreSource,
    patchLspExtensionSource,
  } = await import("../scripts/sync-lsp-extension-policy.mjs");

  const agentDir = makeTmpDir("awp-lsp-bin-");
  const projTs = path.join(agentDir, "ts-proj");
  const binDir = path.join(agentDir, "bin");
  mkdirSync(projTs, { recursive: true });
  mkdirSync(binDir, { recursive: true });
  writeFileSync(path.join(projTs, "tsconfig.json"), "{}");

  const fakeTsLs = path.join(binDir, "typescript-language-server");
  const fakeRuff = path.join(binDir, "ruff");
  writeFileSync(fakeTsLs, "#!/bin/sh\necho '6.1.0'\n");
  writeFileSync(fakeRuff, "#!/bin/sh\necho 'ruff 0.17.8'\n");
  chmodSync(fakeTsLs, 0o755);
  chmodSync(fakeRuff, 0o755);

  try {
    clearCommandExistsCache();
    invalidateLspToolchainCache();
    assert.equal(defaultCommandExists("typescript-language-server", agentDir), true);
    assert.equal(defaultCommandExists("ruff", agentDir), true);

    const eff = evaluateEffectiveLspDecision({ cwd: projTs, agentDir });
    assert.equal(eff.allowed, true);
    assert.deepEqual(eff.classification.recommendedServers, ["typescript"]);

    const tc = getLspToolchainStatus({ agentDir, forceRefresh: true });
    assert.equal(tc.readyCount, 2);
    assert.equal(tc.items.find((i) => i.id === "typescript-language-server")?.version, "6.1.0");
    assert.equal(tc.items.find((i) => i.id === "ruff")?.version, "0.17.8");

    // Verify sync-lsp-extension-policy patches <agentDir>/bin and preserves analyzer/formatter outputs in agent_end mode
    const sampleCore = [
      'const SEARCH_PATHS = [',
      '  ...(process.env.PATH?.split(path.delimiter) || []),',
      '];',
      'function which(cmd: string) {',
      '  for (const dir of SEARCH_PATHS) {',
      '  }',
      '}',
      'function buildSpawnEnv(settings: LSPServerSettings): NodeJS.ProcessEnv {',
      '  return settings.env ? { ...process.env, ...settings.env } : process.env;',
      '}',
      'export async function shutdownManager(): Promise<void> {',
      '  const manager = sharedManager;',
      '  if (!manager) return;',
      '',
      "  // Clear singleton pointers first so new requests never receive a manager",
      "  // that's currently being shut down.",
      '  sharedManager = null;',
      '  managerCwd = null;',
      '',
      '  await manager.shutdown();',
      '}',
      '  async stopClient(client: any) {',
      '    try { client.connection.end(); } catch {}',
      '    try { client.process.kill(); } catch {}',
      '  }',
    ].join("\n");
    const patchedCore = patchLspCoreSource(sampleCore);
    assert.ok(patchedCore.includes("resolveAwpAgentBinDirs"));
    assert.ok(patchedCore.includes("export async function shutdownServer"));

    const sampleFormatter = [
      'import * as path from "node:path";',
      'const SEARCH_PATHS = [',
      '  ...(process.env.PATH?.split(path.delimiter) || []),',
      '];',
      'function which(cmd: string) {',
      '  for (const dir of SEARCH_PATHS) {',
      '  }',
      '}',
      'function buildFormatterEnv(settings: FormatterSettings): Record<string, string> | undefined {',
      '  const env = getFormatterEnv(settings);',
      '  return env ? { ...process.env, ...env } as Record<string, string> : undefined;',
      '}',
    ].join("\n");
    const patchedFmt = patchFormatterOrAnalyzerSource(sampleFormatter, "formatter");
    assert.ok(patchedFmt.includes("resolveAwpAgentBinDirs"));

    const sampleLsp = [
      'import { formatDiagnostic, getOrCreateManager, getServerConfigsForFile, shutdownManager } from "./lsp-core.js";',
      '  let autoDisabledReason: string | null = null;',
      '  async function processMutationToolFiles(',
      '    toolName: string,',
      '    input: Record<string, unknown>,',
      '    ctx: ExtensionContext,',
      '  ): Promise<string[]> {',
      '    const filePaths = extractToolFilePaths(toolName, input);',
      '    if (filePaths.length === 0) return [];',
      '    return [];',
      '  }',
      '    if (extras.length === 0 || hookMode === "agent_end" || hookMode === "disabled") return;',
    ].join("\n");
    const patchedLsp = patchLspExtensionSource(sampleLsp);
    assert.equal(patchedLsp.includes('hookMode === "agent_end" || hookMode === "disabled"'), false);
    assert.ok(patchedLsp.includes('wsPolicy.source === "override_force_disable"'));
  } finally {
    clearCommandExistsCache();
    invalidateLspToolchainCache();
    rmSync(agentDir, { recursive: true, force: true });
  }
});
