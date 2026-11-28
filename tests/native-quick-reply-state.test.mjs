import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
const source=fs.readFileSync(new URL('../enhancements/modules/05-composer-and-input-workflow.js',import.meta.url),'utf8');const ast=ts.createSourceFile('composer.js',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
function declaration(name){let result;function walk(n){if(ts.isFunctionDeclaration(n)&&n.name?.text===name)result=n.getText(ast);ts.forEachChild(n,walk)}walk(ast);assert.ok(result,name);return result}
test('A to B with the same availability notifies the native composer with new action identity',()=>{
 let events=0,active={id:'a',text:'Choose A',message:'A',mode:'send',source:'tool'};const selection={assistantEntryId:'entry-1',revision:4};const c={lastComposerSubmissionState:null,isPluginEnabled:()=>true,listAnnotations:()=>[],findComposerTextarea:()=>({}),isChatSessionRunning:()=>false,isComposerInputEmpty:()=>true,composerHasAnySendPayload:()=>false,getActiveQuickReply:()=>active,currentQuickActionSelection:()=>({...selection,action:{id:active.id}}),getCurrentSessionId:()=> 'session-1',window:{dispatchEvent:()=>events++},Event:class{}};vm.createContext(c);vm.runInContext(declaration('getQuickReplySnapshot')+';'+declaration('getComposerSubmissionState')+';'+declaration('notifyComposerSubmissionStateChange')+';globalThis.read=getComposerSubmissionState;globalThis.notify=notifyComposerSubmissionStateChange',c);
 c.notify();assert.equal(events,1);assert.equal(c.read().quickReply?.id,'a');active={...active,id:'b',text:'Choose B',message:'B'};c.notify();assert.equal(events,2,'changing actions must update React even when both are available');assert.equal(c.read().quickReply?.id,'b');
});

test('identity stays recheckable while the action text is in the composer',()=>{
 const c={isPluginEnabled:()=>true,isChatSessionRunning:()=>false,getActiveQuickReply:()=>({id:'a',text:'Choose A',message:'A',mode:'send'}),currentQuickActionSelection:()=>({assistantEntryId:'entry-1',revision:4,action:{id:'a'}}),getCurrentSessionId:()=> 'session-1'};vm.createContext(c);vm.runInContext(declaration('getQuickReplySnapshot')+';globalThis.read=getQuickReplySnapshot',c);const value=c.read();assert.equal(value.sessionId,'session-1');assert.equal(value.assistantEntryId,'entry-1');assert.equal(value.message,'A');c.isChatSessionRunning=()=>true;assert.equal(c.read(),null);
});

test('legacy capture leaves native composer clicks to React',()=>{
 const owner={};const button={closest:selector=>selector.includes('data-pi-native-quick-reply-owner')?owner:null};const c={quickReplyPassthrough:false,isNativeComposerLayoutButton:()=>{throw Error('legacy path reached')}};vm.createContext(c);vm.runInContext(declaration('consumeQuickReplyClick')+';globalThis.consume=consumeQuickReplyClick',c);assert.equal(c.consume({target:{closest:()=>button}}),false);
});

test('legacy sync does not rewrite the native composer button',()=>{
 let notified=0;const owner={};const textarea={parentElement:{},closest:selector=>selector.includes('data-pi-native-quick-reply-owner')?owner:null};const c={window:{__PI_ENH_DISABLE_QUICK_ACTION_CONTEXT_FETCH__:true},document:{querySelectorAll:()=>[]},notifyComposerSubmissionStateChange:()=>notified++,isPluginEnabled:()=>true,hideQuickActionToolCards:()=>{},findComposerTextarea:()=>textarea,bindComposerInputListener:()=>{},isChatSessionRunning:()=>false,isComposerInputEmpty:()=>true,composerHasAnySendPayload:()=>false,removeQuickActionDoms:()=>{},replaceButtonSendText:()=>{throw Error('native button mutated')}};vm.createContext(c);vm.runInContext(declaration('syncQuickActionButtons')+';globalThis.sync=syncQuickActionButtons',c);c.sync();assert.equal(notified,1);
});
