import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
const text=fs.readFileSync(new URL('../enhancements/modules/06-chat-view-and-tool-cards.js',import.meta.url),'utf8');
const ast=ts.createSourceFile('enhancement.js',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
function declaration(name){let result;function visit(n){if(ts.isFunctionDeclaration(n)&&n.name?.text===name)result=n.getText(ast);ts.forEachChild(n,visit)}visit(ast);assert.ok(result,name);return result}
test('legacy speed writer leaves a native-owned speed host untouched',()=>{
 let touched=false;const host={getAttribute:k=>k==='data-pi-native-model-speed-host'?'true':null,querySelectorAll(){touched=true;throw Error('native host mutated')}};const c={};vm.createContext(c);vm.runInContext(declaration('upsertModelSpeedBadge')+';globalThis.update=upsertModelSpeedBadge',c);c.update({querySelectorAll:()=>[host]},{tps:12,output:12});assert.equal(touched,false);
});

test('the native speed setting follows the existing enhancement preference',async()=>{
 const {createJiti}=await import('jiti');const j=createJiti(import.meta.url,{jsx:{runtime:'automatic'},tsconfigPaths:true});const {nativeModelSpeedEnabled}=await j.import('../lib/native-model-speed.ts');const previous=globalThis.window;let enabled=true;globalThis.window={__PI_ENH_IS_PLUGIN_ENABLED__:()=>enabled};
 try{assert.equal(nativeModelSpeedEnabled(),true);enabled=false;assert.equal(nativeModelSpeedEnabled(),false)}finally{if(previous===undefined)delete globalThis.window;else globalThis.window=previous}
});

test('real Pi and Codex historical messages own their speed hosts while streaming keeps the legacy host',async()=>{
 const {createJiti}=await import('jiti');const j=createJiti(import.meta.url,{jsx:{runtime:'automatic'},tsconfigPaths:true});const React=await j.import('react');const {renderToStaticMarkup}=await j.import('react-dom/server');const {MessageView}=await j.import('../components/MessageView.tsx');const {I18nProvider}=await j.import('../hooks/useI18n.tsx');const msg={role:'assistant',provider:'codex',model:'test',timestamp:1,content:[{type:'text',text:'fixture'}]};const render=props=>renderToStaticMarkup(React.createElement(I18nProvider,null,React.createElement(MessageView,{message:msg,sessionId:'codex:a',entryId:'same',...props})));
 assert.match(render({executionEngine:'codex'}),/data-pi-native-model-speed-host="true"/);assert.doesNotMatch(render({executionEngine:'codex',isStreaming:true}),/data-pi-native-model-speed-host/);assert.match(render({executionEngine:'pi'}),/data-pi-native-model-speed-host="true"/);assert.match(render({executionEngine:'pi',sessionId:undefined,entryId:undefined}),/data-pi-native-model-speed-host="true"/);
});

test('native pages skip legacy history calculation while older pages retain it',()=>{
 const values=[];const noop=()=>{};const c={window:{},setKnownStepSpeed:(id,metric)=>values.push({id,tps:metric.output/metric.durationSec}),setKnownTurnMetric:noop,recordActiveTurnStart:noop,clearActiveTurn:noop,isChatSessionRunning:()=>false,getCurrentSessionId:()=> 'fixture',syncAllDurationBadges:noop,syncAllUsageBadges:noop,syncAllModelSpeedBadges:noop,syncAllTaskToolAutoCollapse:noop};vm.createContext(c);vm.runInContext(declaration('parseSessionData')+';globalThis.parse=parseSessionData',c);
 const payload={context:{messages:[{role:'assistant',timestamp:1700000000000,completedAt:1700000010000,usage:{output:120},content:[{type:'text',text:'ok'}]}],entryIds:['entry']},tree:[]};c.parse(payload,'fixture');assert.equal(values.length,1);assert.equal(values[0].tps,12);values.length=0;c.window.__PI_ENH_NATIVE_HISTORY_SPEED__=1;c.parse(payload,'fixture');assert.equal(values.length,0);
});

test('native history capability is explicitly registered on the owning page',async()=>{
 const {createJiti}=await import('jiti');const j=createJiti(import.meta.url,{jsx:{runtime:'automatic'},tsconfigPaths:true});const {installNativeHistorySpeedFlag}=await j.import('../lib/native-model-speed.ts');const win={};installNativeHistorySpeedFlag(win);assert.equal(win.__PI_ENH_NATIVE_HISTORY_SPEED__,1);
});
