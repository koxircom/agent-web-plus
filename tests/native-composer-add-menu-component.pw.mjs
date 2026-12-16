import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const root=fileURLToPath(new URL('..',import.meta.url)),require=createRequire(root+'/package.json'),{build}=require('esbuild'),{chromium}=require('playwright');
const bundle=await build({stdin:{resolveDir:root,loader:'tsx',contents:`
import React from 'react';import{createRoot}from'react-dom/client';import{ChatInput}from'./components/ChatInput';import{I18nProvider}from'./hooks/useI18n';import{initializeNativeComposerModeStore}from'./lib/native-composer-mode-store';
const engine=new URLSearchParams(location.search).get('engine'),first=engine==='codex'?'codex:one':'pi-one';let state={id:first,mode:'goal',rev:1},calls=[],legacy=0,reject=false;
const store=initializeNativeComposerModeStore(window);store.commitEvent(first,{version:1,mode:'goal',revision:1});
window.__PI_ENH_OPEN_COMPOSER_ADD_MENU__=()=>{legacy++;return true};
const origFetch=window.fetch.bind(window);
window.fetch=async(input,init)=>{const url=typeof input==='string'?input:input instanceof Request?input.url:String(input);if(url.includes('/api/agent/')&&init?.method==='POST'){const body=JSON.parse(String(init.body||'{}'));if(body.type==='set_composer_mode'){const sid=decodeURIComponent(url.split('/api/agent/')[1].split('?')[0]);calls.push({mode:body.mode,id:sid});if(reject){reject=false;return new Response(JSON.stringify({success:false,error:'rejected'}),{status:200,headers:{'content-type':'application/json'}});}state={id:sid,mode:body.mode,rev:state.rev+1};return new Response(JSON.stringify({success:true,data:{extensionStatuses:[{key:'composer-modes',text:JSON.stringify({version:1,mode:body.mode,revision:state.rev})}]}}),{status:200,headers:{'content-type':'application/json'}});}}return origFetch(input,init);};
function App(){const[owner,setOwner]=React.useState(first);window.fixture={setMode:mode=>{state.mode=mode;state.rev++;store.commitEvent(state.id,{version:1,mode,revision:state.rev})},switchOwner:id=>{state={id,mode:'normal',rev:state.rev+1};setOwner(id);store.commitEvent(id,{version:1,mode:'normal',revision:state.rev})},calls:()=>calls.slice(),legacy:()=>legacy,reject:()=>{reject=true},mode:()=>state.mode};return <I18nProvider><ChatInput executionEngine={engine} draftKey={owner} currentPromptSessionId={owner} isStreaming={false} onSend={()=>{}} onAbort={()=>{}} model={{provider:engine,modelId:'fixture'}}/></I18nProvider>}
createRoot(document.getElementById('root')).render(<App/>);`},bundle:true,write:false,format:'iife',outdir:'/fixture',loader:{'.css':'empty','.svg':'text','.png':'empty','.woff2':'empty'},alias:{'@':root},define:{'process.env.NODE_ENV':'"production"'}});
const server=createServer((req,res)=>{if(req.url==='/bundle.js'){res.setHeader('content-type','text/javascript');return res.end(bundle.outputFiles[0].text)}if(req.url.startsWith('/api/')){res.setHeader('content-type','application/json');return res.end('{"success":true,"data":{},"commands":[],"modelList":[],"sessions":[]}')}res.setHeader('content-type','text/html');res.end('<!doctype html><div id="root"></div><script src="/bundle.js"></script>')});
let browser;try{await new Promise(r=>server.listen(0,'127.0.0.1',r));browser=await chromium.launch({headless:true,...(process.env.AWP_TEST_CHROMIUM_PATH?{executablePath:process.env.AWP_TEST_CHROMIUM_PATH}:{}),args:['--no-sandbox']});
for(const engine of ['pi','codex'])for(const width of [390,1280]){
 const page=await browser.newPage({viewport:{width,height:844}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.addInitScript(()=>{localStorage.setItem('pi-enh-settings-v1',JSON.stringify({features:{'composer-modes':{enabled:true},'codex-composer-layout':{enabled:true}}}));window.__pickerCalls=[];window.showOpenFilePicker=()=>{window.__pickerCalls.push(navigator.userActivation.isActive);return Promise.reject(new DOMException('cancelled','AbortError'))}});
 await page.goto('http://127.0.0.1:'+server.address().port+'/?engine='+engine);
 const add=page.getByRole('button',{name:'打开附件与模式菜单'});await add.waitFor();await add.click();
 const menu=page.getByRole('menu',{name:'输入框模式与附件菜单'}),goal=menu.getByRole('menuitemradio',{name:'目标模式：设置要持续追求的目标'}),plan=menu.getByRole('menuitemradio',{name:'计划模式：开启计划模式'});
 await menu.waitFor();await page.waitForFunction(()=>document.activeElement?.getAttribute('role')==='menuitem');
 assert.equal(await goal.getAttribute('aria-checked'),'true');await page.keyboard.press('ArrowDown');assert.equal(await goal.evaluate(el=>el===document.activeElement),true);
 await page.evaluate(()=>window.fixture.setMode('plan'));await page.waitForFunction(()=>document.querySelector('[aria-label="计划模式：开启计划模式"]')?.getAttribute('aria-checked')==='true');
 assert.equal(await goal.getAttribute('aria-checked'),'false');await goal.click();await page.waitForFunction(()=>window.fixture.calls().length===1);
 assert.equal((await page.evaluate(()=>window.fixture.calls()))[0].mode,'goal');assert.equal(await page.evaluate(()=>window.fixture.legacy()),0);
 await add.click();await menu.waitFor();await page.evaluate(()=>{window.fixture.setMode('plan');document.querySelector('[aria-label="目标模式：设置要持续追求的目标"]').click()});
 await page.waitForFunction(()=>window.fixture.calls().length===2);assert.equal((await page.evaluate(()=>window.fixture.calls()))[1].mode,'goal','activation reads the store before React paints');
 await add.click();await menu.waitFor();await goal.click();await page.waitForFunction(()=>window.fixture.calls().length===3);assert.equal((await page.evaluate(()=>window.fixture.calls()))[2].mode,'normal','clicking the active mode returns to normal');
 const draft=page.locator('textarea').first();await draft.fill('模式切换保留草稿');await page.evaluate(()=>window.fixture.reject());await add.click();await menu.waitFor();await plan.click();await page.waitForFunction(()=>window.fixture.calls().length===4);assert.equal(await page.evaluate(()=>window.fixture.mode()),'normal');assert.equal(await draft.inputValue(),'模式切换保留草稿');
 await add.click();await menu.waitFor();await page.keyboard.press('Escape');await menu.waitFor({state:'detached'});assert.equal(await add.evaluate(el=>el===document.activeElement),true);
 await add.click();await menu.waitFor();await menu.getByRole('menuitem',{name:/添加文件/}).click();await menu.waitFor({state:'detached'});assert.deepEqual(await page.evaluate(()=>window.__pickerCalls),[true]);
 await page.evaluate(()=>{window.showOpenFilePicker=undefined});await add.click();await menu.waitFor();const chooser=page.waitForEvent('filechooser');await menu.getByRole('menuitem',{name:/添加文件/}).click();await chooser;await menu.waitFor({state:'detached'});
 await add.click();await menu.waitFor();await page.mouse.click(width-5,10);await menu.waitFor({state:'detached'});
 await add.click();await menu.waitFor();await page.setViewportSize({width:width+1,height:844});await menu.waitFor({state:'detached'});await page.setViewportSize({width,height:844});
 await add.click();await menu.waitFor();await page.evaluate(()=>window.fixture.switchOwner('other-session'));await menu.waitFor({state:'detached'});
 await page.evaluate(()=>{window.fixture.setMode('plan');localStorage.setItem('pi-enh-settings-v1',JSON.stringify({features:{'composer-modes':{enabled:false},'codex-composer-layout':{enabled:true}}}));window.dispatchEvent(new Event('pi-native-composer-preferences-change'))});
 await add.waitFor({state:'detached'});await page.locator('[data-pi-native-disabled-mode-notice="true"]').waitFor();
 await page.evaluate(()=>{localStorage.setItem('pi-enh-settings-v1',JSON.stringify({features:{'composer-modes':{enabled:true},'codex-composer-layout':{enabled:true}}}));window.dispatchEvent(new Event('pi-native-composer-preferences-change'))});await add.waitFor();
 await page.evaluate(()=>{localStorage.setItem('pi-enh-settings-v1',JSON.stringify({features:{'composer-modes':{enabled:true},'codex-composer-layout':{enabled:false}}}));window.dispatchEvent(new Event('pi-native-composer-preferences-change'))});
 await add.waitFor({state:'detached'});assert.equal(await page.locator('[data-pi-attach-image="true"]').count(),1);assert.equal(await page.evaluate(()=>window.fixture.legacy()),0);
 assert.deepEqual(errors,[]);await page.close();
}console.log('native add menu: Pi/Codex, stale state, picker, keyboard, dismissal and owner passed');
}finally{await browser?.close();server.closeAllConnections();await new Promise(r=>server.close(r))}
