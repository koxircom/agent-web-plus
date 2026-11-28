// Real MessageView and legacy compatibility function, with all side effects faked.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require=createRequire(import.meta.url),{build}=require('esbuild'),{chromium}=require('playwright'),ts=require('typescript');
const root=fileURLToPath(new URL('..',import.meta.url));
const oldSource=fs.readFileSync(path.join(root,'enhancements/modules/06-chat-view-and-tool-cards.js'),'utf8');
const ast=ts.createSourceFile('old.js',oldSource,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS),wanted=new Set(['extractLocalPath','syncLocalPathLauncher','removeLocalPathLauncher','onLocalPathClick']),functions=[];
function visit(n){if(ts.isFunctionDeclaration(n)&&wanted.has(n.name?.text))functions.push(n.getText(ast));ts.forEachChild(n,visit)}visit(ast);assert.equal(functions.length,4);
const markdown='路径 `/workspace/work/demo.md`，链接 [`/workspace/work/linked.md`](https://example.com)，嵌套 [**`/workspace/work/nested.md`**](https://example.com)，引号 `" /workspace/work/quoted.md "`，普通 `not-a-path`，以及 [本地文件](/workspace/work/demo.md)。\n\n```text\n/workspace/work/block.md\n```';
const bundle=await build({stdin:{resolveDir:root,loader:'tsx',contents:`
 import React from 'react';import{createRoot}from'react-dom/client';import{MessageView}from'./components/MessageView';import{I18nProvider}from'./hooks/useI18n';
 const text=${JSON.stringify(markdown)};window.__events=[];window.__enabled=true;window.__allow=true;
 window.__PI_ENH_IS_PLUGIN_ENABLED__=(id)=>id==='local-path-launcher'?window.__enabled:false;
 window.__PI_WEB_NATIVE_PANELS__={authorizeFileAction:()=>window.__allow,openFile:(filePath,fileName,options)=>{if(!window.__allow)return false;window.__events.push({action:'view',filePath,fileName,options});return true}};
 Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>window.__events.push({action:'copy',text})},configurable:true});
 function isPluginEnabled(){return window.__enabled}function syncLocalMarkdownImages(){}function openFileInRightViewer(path){window.__events.push({action:'legacy-view',path});return true}function flashPathBtn(){}function copyText(){}function showToast(){}function triggerSilentProtocol(){}
 ${functions.join('\n')}
 window.__legacySync=syncLocalPathLauncher;window.__legacyRemove=removeLocalPathLauncher;document.addEventListener('click',onLocalPathClick);
 window.__toggle=enabled=>{window.__enabled=enabled;window.dispatchEvent(new Event('pi:local-path-preferences-change'))};
 const engine=new URLSearchParams(location.search).get('engine');const user={role:'user',content:text,timestamp:1};const assistant={role:'assistant',content:[{type:'text',text}],timestamp:2,model:'test',provider:'test',stopReason:'stop'};
 createRoot(document.getElementById('root')).render(<I18nProvider><main className="chat-content"><section id="user"><MessageView message={user} executionEngine={engine} sessionId="fixture" entryId="u" onOpenFile={(filePath,page)=>window.__events.push({action:"link",filePath,page})} /></section><section id="assistant"><MessageView message={assistant} executionEngine={engine} sessionId="fixture" entryId="a" onOpenFile={(filePath,page)=>window.__events.push({action:"link",filePath,page})} /></section><section id="legacy"><code>/workspace/work/legacy.md</code></section></main></I18nProvider>);
 `},bundle:true,write:false,format:'iife',alias:{'@':root},loader:{'.css':'empty','.woff2':'dataurl','.woff':'dataurl','.ttf':'dataurl'},define:{'process.env.NODE_ENV':'"production"'}});
const css=fs.readFileSync(path.join(root,'app/enhancements.css'),'utf8');
const server=http.createServer((req,res)=>{if(req.url.startsWith('/bundle')){res.setHeader('content-type','text/javascript');return res.end(bundle.outputFiles[0].text)}res.setHeader('content-type','text/html');res.end(`<html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style></head><body><div id="root"></div><script src="/bundle.js"></script></body></html>`)});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const origin=`http://127.0.0.1:${server.address().port}`;
const browser=await chromium.launch({headless:true});const summaries=[];
try{for(const engine of ['pi','codex'])for(const width of [320,768,1280]){
 const context=await browser.newContext({viewport:{width,height:800}}),page=await context.newPage(),errors=[],opens=[];page.on('pageerror',e=>errors.push(e.message));page.on('request',request=>{if(request.url().startsWith('http://127.0.0.1:30149/open?')) opens.push(new URL(request.url()).searchParams.get('path'))});
 await page.route('http://127.0.0.1:30149/**',async route=>{await route.fulfill({status:200,headers:{'access-control-allow-origin':'*'},body:'ok'})});
 await page.goto(`${origin}/?engine=${engine}`);await page.locator('#assistant [data-pi-native-local-path-owner]').waitFor();
 for(const role of ['user','assistant']){
  const area=page.locator(`#${role}`),groups=area.locator('.pi-enh-path-actions');await assertCount(groups,4);
  assert.equal(await area.locator('a .pi-enh-path-actions').count(),0,'controls must not be nested in links');
  assert.equal(await area.locator('pre .pi-enh-path-actions').count(),0,'code blocks must remain unchanged');
  const sizes=await groups.first().locator('button').evaluateAll(buttons=>buttons.map(b=>{const r=b.getBoundingClientRect();return [r.width,r.height]}));assert.deepEqual(sizes,[[20,20],[20,20],[20,20]]);
 }
 const external=page.locator('#user a[href="https://example.com"]').first();assert.equal(await external.getAttribute('target'),'_blank');assert.equal(await external.getAttribute('rel'),'noopener noreferrer');await page.locator('#user a').getByText('本地文件',{exact:true}).click();assert.equal((await page.evaluate(()=>window.__events)).filter(e=>e.action==='link'&&e.filePath==='/workspace/work/demo.md').length,1);
 await page.evaluate(()=>window.__legacySync());assert.equal(await page.locator('#legacy .pi-enh-path-actions button').count(),3);assert.equal(await page.locator('#user .pi-enh-path-actions').count(),4);
 await page.locator('#user .pi-enh-path-view').first().click();await page.locator('#assistant .pi-enh-path-copy').first().click();await page.waitForFunction(()=>window.__events.some(x=>x.action==='copy'));
 let events=await page.evaluate(()=>window.__events);assert.equal(events.filter(x=>x.action==='view').length,1);assert.equal(events.find(x=>x.action==='view').filePath,'/workspace/work/demo.md');assert.equal(events.filter(x=>x.action==='copy').length,1);assert.equal(events.find(x=>x.action==='copy').text,'/workspace/work/demo.md');await page.locator('#user .pi-enh-path-copy').nth(3).click();await page.waitForFunction(()=>window.__events.filter(x=>x.action==='copy').length===2);events=await page.evaluate(()=>window.__events);assert.equal(events.filter(x=>x.action==='copy')[1].text,'/workspace/work/quoted.md');
 await page.locator('#assistant .pi-enh-path-open').first().click();await page.waitForFunction(()=>document.querySelector('#assistant .pi-enh-path-open')?.textContent==='✓');assert.deepEqual(opens,['/workspace/work/demo.md']);
 await page.unroute('http://127.0.0.1:30149/**');await page.route('http://127.0.0.1:30149/**',route=>route.fulfill({status:503,headers:{'access-control-allow-origin':'*'},body:'unavailable'}));await page.locator('#assistant .pi-enh-path-open').first().click();await page.waitForFunction(()=>document.getElementById('pi-enh-protocol-frame')?.getAttribute('src')?.startsWith('pi-open://'));assert.equal(await page.locator('#pi-enh-protocol-frame').getAttribute('src'),'pi-open://'+encodeURIComponent('/workspace/work/demo.md'));assert.equal(opens.length,2);
 await page.evaluate(()=>{window.__allow=false});await page.locator('#user .pi-enh-path-copy').first().click();await page.locator('#user .pi-enh-path-open').first().click();await page.waitForTimeout(50);events=await page.evaluate(()=>window.__events);assert.equal(events.filter(x=>x.action==='copy').length,2,'denied action must not touch clipboard');assert.equal(opens.length,2,'denied action must not call the native bridge');
 await page.evaluate(()=>{window.__legacyRemove();window.__toggle(false)});await page.waitForFunction(()=>document.querySelectorAll('#user .pi-enh-path-actions,#assistant .pi-enh-path-actions').length===0);assert.equal(await page.locator('#legacy .pi-enh-path-actions').count(),0);
 await page.evaluate(()=>{window.__allow=true;window.__toggle(true);window.__legacySync()});await assertCount(page.locator('#user .pi-enh-path-actions'),4);await assertCount(page.locator('#legacy .pi-enh-path-actions'),1);
 assert.deepEqual(errors,[]);summaries.push({engine,width,groupsPerMessage:4,buttons:[20,20],linkedControlsOutsideAnchor:true,legacyCompatible:true,permissionGate:true});await context.close();
}console.log(JSON.stringify({ok:true,summaries}));}finally{await browser.close();await new Promise(resolve=>server.close(resolve))}
async function assertCount(locator,n){await locator.first().waitFor();assert.equal(await locator.count(),n)}
