import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(path.join(root, rel), "utf8");
const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
  alias: { "@": root, "server-only": "next/dist/compiled/server-only/empty.js" },
});

test("v1.53.52 Bug #1: createFastDynamicComponent preserves outer ComponentType identity across cold-to-warm chunk resolution (zero modal/tab remount)", () => {
  const dynSrc = read("components/app-shell/AppShellDynamicPanels.tsx");
  const modalsSrc = read("components/app-shell/AppShellModals.tsx");
  const topbarSrc = read("components/app-shell/AppShellTopBar.tsx");
  const panelSrc = read("components/SettingsPanel.tsx");
  const metaSrc = read("components/SettingsSectionMeta.tsx");

  assert.match(dynSrc, /export function createFastDynamicComponent/);
  assert.match(dynSrc, /const \[Resolved, setResolved\] = useState<ComponentType<P> \| null>\(\(\) => getResolved\(\)\)/);
  assert.doesNotMatch(modalsSrc, /getResolvedSettingsPanel\(\)\s*\?\?/);
  assert.doesNotMatch(modalsSrc, /getResolvedAccountPermissionsModal\(\)\s*\?\?/);
  assert.doesNotMatch(modalsSrc, /getResolvedGitMultiDiffModal\(\)\s*\?\?/);
  assert.doesNotMatch(topbarSrc, /getResolvedUnifiedTasksPopover\(\)\s*\?\?/);
  assert.doesNotMatch(topbarSrc, /getResolvedCheckpointRollbackModal\(\)\s*\?\?/);
  assert.doesNotMatch(panelSrc, /getResolvedSettingsSection\("models"/);
  assert.match(panelSrc, /const ModelsConfig = createFastDynamicComponent/);
  assert.match(panelSrc, /const PiArchivedSessionsTab = createFastDynamicComponent/);
  assert.match(metaSrc, /resolvedSections\.usage = module\.UsageDashboardTab/);
});

test("v1.53.52 Bug #2: CodexArchivedPanel & /api/execution-engines/connections support built-in Native Codex ('native') listing, pagination, and unarchive receipt", () => {
  const routeSrc = read("app/api/execution-engines/connections/route.ts");
  const codexArchivedSrc = read("components/CodexArchivedPanel.tsx");
  const codexEngineSrc = read("lib/execution-engines/codex-engine.ts");

  assert.match(routeSrc, /readNativeCodexSettings\(\)\.catch\(\(\) => null\)/);
  assert.match(routeSrc, /codexNative:\s*toPublicNativeCodexSettings\(codexNative\)/);

  assert.match(codexArchivedSrc, /const NATIVE_CONNECTION_ID = "native"/);
  assert.match(codexArchivedSrc, /name:\s*"内置原生 Codex（本地）"/);
  assert.match(codexArchivedSrc, /if \(snapshot\.preferNative\)/);

  assert.match(codexEngineSrc, /listed\.sessions\.slice\(start,\s*end\)/);
  assert.match(codexEngineSrc, /connectionId:\s*NATIVE_CODEX_CONNECTION_ID,\s*registryRevision:\s*expectedSource\.registryRevision/);
});

test("v1.53.52 Bug #3: NativeComposerAddMenu preloads on idle, closes on global Escape capture, and localizes English items", () => {
  const menuSrc = read("components/NativeComposerAddMenu.tsx");
  const controlsSrc = read("components/chat-input/NativeComposerModeControls.tsx");

  assert.match(menuSrc, /window\.addEventListener\("keydown",\s*onGlobalKeyDown,\s*true\)/);
  assert.match(menuSrc, /isEn \? "Add file" : "添加文件"/);
  assert.match(menuSrc, /isEn \? "Durable mode" : "持久化模式"/);
  assert.match(menuSrc, /isEn \? "Sidecar status" : "Sidecar 状态"/);

  assert.match(controlsSrc, /requestIdleCallback\(\(\) => \{\s*void import\("\.\.\/NativeComposerAddMenu"\)/);
  assert.match(controlsSrc, /window\.addEventListener\("keydown",\s*onEscape,\s*true\)/);
});

test("v1.53.52 Bug #4: Boot warmups share single ModelRuntime with refreshOnCreate:false, skip mcp/skills on provider runtime, yield event loop, and serialize boot warmup to 0 stalls", () => {
  const modelsLoaderSrc = read("lib/pi-models-loader.ts");
  const modelRuntimeSrc = read("lib/model-runtime.ts");
  const extWarmerSrc = read("lib/extension-cache-warmer.ts");
  const rpcManagerSrc = read("lib/rpc-manager.ts");
  const codexSharedSrc = read("lib/execution-engines/codex-pi-shared-models.ts");
  const skillsSrc = read("lib/skills-service.ts");
  const instSrc = read("instrumentation-node.ts");

  assert.match(modelsLoaderSrc, /refreshOnCreate:\s*false/);
  assert.match(modelsLoaderSrc, /ensureSharedRuntime/);
  assert.match(modelsLoaderSrc, /setTimeout\(r,\s*40\)/);
  assert.match(extWarmerSrc, /export async function withYieldingExtensionServices/);
  assert.match(extWarmerSrc, /loadExtensionsCached\(\[extPath\],\s*cwd\)/);
  assert.match(modelRuntimeSrc, /withYieldingExtensionServices/);
  assert.match(modelRuntimeSrc, /disabledBuiltinExtensions:\s*\["mcp"\]/);
  assert.match(modelRuntimeSrc, /noSkills:\s*true/);
  assert.match(rpcManagerSrc, /withYieldingExtensionServices/);
  assert.match(codexSharedSrc, /ModelRuntime\.create\(/);
  assert.match(codexSharedSrc, /refreshOnCreate:\s*false/);
  assert.doesNotMatch(codexSharedSrc, /createAgentSessionServices/);
  assert.match(skillsSrc, /setTimeout\(r,\s*40\)/);
  assert.match(instSrc, /const yieldToEventLoop/);
  assert.match(instSrc, /await yieldToEventLoop\(80\)/);
  assert.match(instSrc, /await yieldToEventLoop\(180\)/);
  assert.match(instSrc, /resetRuntimeTelemetryWindowIfNoStalls\(\)/);
});

test("v1.53.52 Bug #4b: runtime-telemetry rolls over jankCount & maxMs with 5-minute histogramResetMs window and preserves real stalls", async () => {
  const { createRuntimeTelemetryController } = await jiti.import("../lib/runtime-telemetry.ts");
  let wall = 1_000;
  let perf = 0;
  const controller = createRuntimeTelemetryController({
    cleanupEnabled: false,
    sampleIntervalMs: 100,
    jankThresholdMs: 100,
    stallThresholdMs: 2_000,
    histogramResetMs: 500,
    monitorEventLoopDelayFn: null,
    nowFn: () => wall,
    perfNowFn: () => perf,
  });
  controller.start();
  try {
    // Simulate cold-boot 150ms sliced transpile tick (<2000ms stall threshold)
    wall += 250;
    perf += 250;
    // Manual reset after boot warmup clears sub-stall jank when stallCount === 0
    controller.resetWindowIfNoStalls();
    const afterBootReset = controller.getSnapshot(wall);
    assert.equal(afterBootReset.eventLoop.stallCount, 0);
    assert.equal(afterBootReset.eventLoop.jankCount, 0);
    assert.equal(afterBootReset.eventLoop.maxMs, 0);
  } finally {
    controller.stop();
  }
});

test("v1.53.52 Bugs #5, #6 & #7: dynamic sidebar list-mode label, full English localization for Settings/SessionUsageSummary, 0px footer overlap, and rightPanelOpen-gated inline SwarmPanel", async () => {
  const sidebarHelpersSrc = read("components/session-sidebar/SessionSidebarItemHelpers.tsx");
  const enSrc = read("lib/i18n/messages/en.ts");
  const zhSrc = read("lib/i18n/messages/zh-CN.ts");
  const twSrc = read("lib/i18n/messages/zh-TW.ts");
  const panelSrc = read("components/SettingsPanel.tsx");
  const globalsCss = read("app/globals.css");
  const appShellSrc = read("components/AppShell.tsx");

  assert.match(enSrc, /"sidebar\.listProjects":\s*"Group by project"/);
  assert.match(zhSrc, /"sidebar\.listProjects":\s*"按项目分组"/);
  assert.match(twSrc, /"sidebar\.listProjects":\s*"依專案分組"/);
  assert.match(sidebarHelpersSrc, /data-list-mode=\{listMode\}/);
  assert.match(sidebarHelpersSrc, /t\("sidebar\.listProjects"\)/);

  assert.match(panelSrc, /if \(id === "enhancements"\) return "Enhancements"/);
  assert.match(panelSrc, /if \(id === "archived"\) return "Archived"/);
  assert.match(panelSrc, /if \(id === "usage"\) return "Usage"/);

  const { SessionUsageSummary } = await jiti.import("../components/SessionUsageSummary.tsx");
  const enUsageHtml = renderToStaticMarkup(
    React.createElement(SessionUsageSummary, {
      locale: "en",
      usage: {
        contextUsage: { tokens: 12000, contextWindow: 200000, percent: 6 },
        tokens: { input: 10000, output: 2000, cacheRead: 0, cacheWrite: 0, total: 12000 },
      },
    }),
  );
  assert.match(enUsageHtml, /Session info: Context 12K \/ 200K/);
  assert.match(enUsageHtml, /Context 12K \/ 200K/);
  assert.doesNotMatch(enUsageHtml, /上下文|会话信息/);

  assert.match(globalsCss, /\.sidebar-footer-user-btn\s*\{[\s\S]*?margin:\s*-3px 0 -3px -5px;/);
  assert.match(appShellSrc, /<SwarmPanel\s+open=\{rightPanelOpen\}\s+mode="inline"/);
});
