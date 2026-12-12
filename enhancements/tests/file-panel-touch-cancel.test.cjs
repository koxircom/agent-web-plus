const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const root=path.join(__dirname,'../..');
const read=p=>fs.readFileSync(path.join(root,p),'utf8');
test('legacy modules cannot reopen or animate a closed panel on system cancellation',()=>{
 const source=read('lib/enhancements-runtime/composer-and-chat.ts');
 assert.doesNotMatch(source,/function (?:openFilePanel|applySessionPanelState|syncSessionPanelBinding|handleMobileSwipeTouch\w*|setupFilePanel\w*)\(/);
 assert.doesNotMatch(source,/panelGuardObserver|filePanelStateObserver|markMultiTouchShield|2500ms/);
 assert.match(source,/handleUniversalCrossPlatformFileFetch/);
});
test('file bridge delegates once to the native owner, without Fiber crawling, delayed clicks or error DOM replacement',()=>{
 const source=read('lib/enhancements-runtime/composer-and-chat.ts');
 const chatEngine=read('lib/native-chat-view-engine.ts')+'\n'+read('lib/native-chat-view/local-file-links.ts');
 assert.doesNotMatch(source,/findNativeOnOpenFile|cachedNativeOnOpenFile|setupFileViewerAutoHealing|healFileViewer|onLegacyFileLinkClick/);
 assert.match(chatEngine,/__PI_WEB_NATIVE_PANELS__\?\.openFile\(targetFilePath/);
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
 assert.match(app,/!piExecutionReady \|\| !filePanelActivation\.consume\(\)/);
 assert.match(app,/saved\.open && !isTouchCapableFilePanelEnvironment\(\)/);
 assert.match(app,/direction: "either"/);assert.match(app,/inert=\{!rightPanelOpen\}/);
 assert.equal((app.match(/getThreshold: getDrawerSwipeThreshold/g)||[]).length,2,'file and sidebar drawers retain the same existing swipe-distance preference');
});
