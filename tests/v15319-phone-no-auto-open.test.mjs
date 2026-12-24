import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("phone screen work tab is strictly manual and never auto-reopens on session switch or panel hide", async () => {
  const [fileOps, appShell, layoutPanels] = await Promise.all([
    readFile(new URL("../components/app-shell/useAppShellFileAndTrustOps.ts", import.meta.url), "utf8"),
    readFile(new URL("../components/AppShell.tsx", import.meta.url), "utf8"),
    readFile(new URL("../components/app-shell/useAppShellLayoutAndPanels.ts", import.meta.url), "utf8"),
  ]);

  // 1) 切换会话时不再把手机面板作为 preserveWorkTab 自动保留/重开
  assert.doesNotMatch(fileOps, /prevActiveId === PHONE_SCREEN_WORK_TAB_ID && phoneWorkTabOpen\)/);
  assert.match(
    fileOps,
    /if \(phoneWorkTabOpen \|\| prevActiveId === PHONE_SCREEN_WORK_TAB_ID\) \{\s*setPhoneWorkTabOpen\(false\);/,
  );
  // 2) 恢复会话面板时不会因残留 rightPanelOpen 打开空白面板/手机面板
  assert.match(fileOps, /const savedActive = saved\.activeFileTabId === PHONE_SCREEN_WORK_TAB_ID \? null : saved\.activeFileTabId;/);
  assert.match(fileOps, /setRightPanelOpen\(Boolean\(saved\.rightPanelOpen && savedActive\)\);/);
  // 3) 隐藏右侧面板即清理手机工作标签状态，杜绝残留状态下次点会话时自动弹回
  assert.match(
    fileOps,
    /if \(rightPanelOpen \|\| !phoneWorkTabOpen\) return;\s*setPhoneWorkTabOpen\(false\);\s*setActiveFileTabId\(\(cur\) => \(cur === PHONE_SCREEN_WORK_TAB_ID \? null : cur\)\);/,
  );
  // 4) preserveWorkTab 仅保留 swarm / subagents
  assert.match(fileOps, /prevActiveId === SWARM_WORK_TAB_ID && swarmWorkTabOpen/);
  assert.match(fileOps, /prevActiveId === SUBAGENTS_WORK_TAB_ID && subagentsWorkTabOpen/);
  // 5) 手机工作面板没有其他自动打开路径；仅手动入口（顶栏/底栏按钮）调用 openPhoneWorkTab
  assert.doesNotMatch(appShell, /openLiveWorkPanelRef\.current\?\.\(\s*["']phone["']/);
  assert.doesNotMatch(appShell, /openLiveWorkPanel\(\s*["']phone["']/);
  assert.doesNotMatch(layoutPanels, /["']phone["']/);
  assert.match(appShell, /openPhoneWorkTab,/);
});
