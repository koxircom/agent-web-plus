const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const root=path.join(__dirname,'../..');
const read=p=>fs.readFileSync(path.join(root,p),'utf8');
test('legacy enhancement runtime is retired',()=>{
 // lib/enhancements-runtime 已在原生 TS 运行时迁移后退役。
 // 注意：lib/native-chat-view-engine.ts 与 lib/native-chat-view/ 仍是活跃实现，
 // 被 lib/native-chat-view/chat-metrics-runtime.ts 及多个运行时测试引用，不属退役范围。
 assert.equal(fs.existsSync(path.join(root,'lib/enhancements-runtime')),false);
});
test('selection and contact tracking authorizes state changes instead of blocking global input or repairing DOM',()=>{
 const hook=read('hooks/useFilePanelActivation.ts'),core=read('lib/file-panel-activation.ts');
 assert.doesNotMatch(hook+core,/stopImmediatePropagation|preventDefault|MutationObserver|setTimeout|setInterval/);
 assert.match(hook,/selectionchange/);assert.match(core,/scope\.event\.eventPhase === 0/);
 assert.equal(fs.existsSync(path.join(root,'hooks/useTouchContactGuard.ts')),false);
});
test('native AppShell owns opening authorization, touch restore policy, closed inert state and file-panel swipes',()=>{
 const app=read('components/AppShell.tsx')+'\n'+read('components/app-shell/useAppShellFileAndTrustOps.ts');
 assert.match(app,/if \(!rightPanelOpen && !filePanelActivation\.consume\(\)\) return/);
 assert.match(app,/if \(!filePanelActivation\.consume\(\)\) return false/);
 assert.match(app,/\(!piExecutionReady && activeExecutionEngine !== "acp"\) \|\| !filePanelActivation\.consume\(\)/);
 assert.match(app,/saved\.open && !isTouchCapableFilePanelEnvironment\(\)/);
 assert.match(app,/direction: "right"/);
 assert.match(app,/direction: sidebarOpen \? "left" : "right"/);
 assert.match(app,/inert=\{!rightPanelOpen\}/);
 assert.match(app,/getThreshold: \(\) => Math\.max\(60, getDrawerSwipeThreshold\(\)\)/);
 assert.match(app,/getThreshold: getDrawerSwipeThreshold,/);
});
