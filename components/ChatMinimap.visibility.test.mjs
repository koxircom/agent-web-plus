import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
const source=readFileSync(new URL('./ChatMinimap.tsx',import.meta.url),'utf8');
const ast=ts.createSourceFile('minimap.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
let loader,visibility;
function visit(node){
 if(ts.isFunctionDeclaration(node)&&node.name?.text==='shouldShowMinimap')visibility=node.getText(ast).replace('export ','');
 if(ts.isVariableDeclaration(node)&&node.name.getText(ast)==='runContinuousLoad')loader='const '+node.getText(ast);
 ts.forEachChild(node,visit);
}visit(ast);assert(loader);
const js=code=>ts.transpileModule(code,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
test('a short latest tail still exposes older history without fetching it',()=>{
 const c={};vm.runInNewContext(js(visibility)+';this.show=shouldShowMinimap;',c);
 assert.equal(c.show(false,0,true),true);
 assert.equal(c.show(false,0,false),false);
 assert.equal(c.show(false,200,false),true);
 assert.equal(c.show(true,0,false),true);
});
test('navigation does not auto-load history before the user clicks load more',()=>{
 assert.equal(source.includes('initialLoadAttemptRef.current = attemptKey'),false);
 assert.equal(source.includes('点击加载更多'),true);
 assert.equal(source.includes('initialLoadVisibleRef.current) return'),true);
});
test('closing an automatic navigation load lets the current page finish without starting another',async()=>{
 let reads=0;const visible={current:true},messages={current:[{role:'user'}]},context={loadEarlierNativeHistory:async()=>{reads++;messages.current.push({role:'assistant'});visible.current=false;return true},loadEarlierNativeHistoryResult:async()=>{reads++;messages.current.push({role:'assistant'});visible.current=false;return 'loaded'},initialLoadVisibleRef:visible,isLoadingEarlierRef:{current:false},setIsLoadingEarlier(){},setLoadError(){},preservePreviewScroll(){},sessionGenerationRef:{current:1},allMessagesRef:messages,readMinimapHistoryState:()=>({sessionId:'codex:fixture',hasEarlierMessages:true,oldestEntryId:'cursor-'+reads}),waitForCommitFrames:async()=>{},useCallback:fn=>fn};
 vm.runInNewContext(js(loader)+';this.startLoad=runContinuousLoad;',context);context.startLoad(5,'initial');
 for(let i=0;i<5;i++)await new Promise(resolve=>setImmediate(resolve));
 assert.equal(reads,1);assert.equal(context.isLoadingEarlierRef.current,false);
});
