import http from 'node:http';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const root=fileURLToPath(new URL('..',import.meta.url));
const require=createRequire(root+'/package.json');
const {build}=require('esbuild'), {chromium}=require('playwright'), ts=require('typescript');
const source=readFileSync(root+'/enhancements/modules/06-chat-view-and-tool-cards.js','utf8');
const ast=ts.createSourceFile('enhancement.js',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
let legacy;
function visit(node){if(ts.isFunctionDeclaration(node)&&node.name?.text==='checkAndAutoRecoverAccessDenied')legacy=node.getText(ast);ts.forEachChild(node,visit)}
visit(ast); assert.ok(legacy);
const bundle=await build({stdin:{resolveDir:root,loader:'tsx',contents:`
import React from 'react';import{createRoot}from'react-dom/client';import{FileViewer}from'./components/FileViewer';import{I18nProvider}from'./hooks/useI18n';
window.fixture={};window.__PI_ENH_IS_PLUGIN_ENABLED__=()=>true;
function App(){const[e,setEngine]=React.useState('pi');window.fixture.setEngine=setEngine;return <div style={{height:800}}><FileViewer filePath="/fixture/example.md" cwd="/fixture" executionEngine={e} watchEnabled={false} /></div>}
createRoot(document.getElementById('root')).render(<I18nProvider><App/></I18nProvider>);
`},bundle:true,write:false,format:'iife',outdir:'/fixture',loader:{'.css':'empty'},alias:{'@':root},define:{'process.env.NODE_ENV':'"production"'}});
let allowed=false,reads=0;const server=http.createServer((req,res)=>{
 if(req.url==='/bundle.js'){res.setHeader('content-type','text/javascript');return res.end(bundle.outputFiles.find(f=>f.path.endsWith('.js')).text)}
 if(req.url?.startsWith('/api/')){res.setHeader('content-type','application/json');if(req.url.startsWith('/api/git/diff'))return res.end('{"supported":false}');reads++; if(!allowed){res.statusCode=403;return res.end('{"error":"Access denied"}')}return res.end(JSON.stringify({content:'# Recovery fixture',language:'markdown',size:18,nextOffset:18,truncated:false}));}
 res.setHeader('content-type','text/html');return res.end('<!doctype html><html><body><div role="tab" aria-selected="true"><span title="/fixture/example.md"></span></div><div id="root"></div><script src="/bundle.js"></script></body></html>');
});
let browser;
try{
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+server.address().port;
 browser=await chromium.launch({headless:true,...(process.env.AWP_TEST_CHROMIUM_PATH?{executablePath:process.env.AWP_TEST_CHROMIUM_PATH}:{}),args:['--no-sandbox']});
 const result=[];
 for(const engine of ['pi','codex'])for(const width of [390,1280]){
  allowed=false;const page=await browser.newPage({viewport:{width,height:900}});const errors=[];page.on('pageerror',e=>errors.push(e.name));
  await page.goto(origin);await page.evaluate(engine=>window.fixture.setEngine(engine),engine);await page.getByText('Access denied',{exact:true}).waitFor();
  await page.evaluate(legacy=>{const f=new Function('isPluginEnabled',legacy+'; return checkAndAutoRecoverAccessDenied;')(()=>true);f()},legacy);
  const present=await page.getByText('Access denied',{exact:true}).count();
  if(!present){console.log(JSON.stringify({engine,width,legacyOverwroteNativeError:true}));process.exitCode=1;await page.close();continue}
  await page.evaluate(legacy=>{const node=document.createElement('div');node.id='legacy-error';node.style.color='#f87171';node.textContent='Access denied';document.body.append(node);const f=new Function('isPluginEnabled',legacy+'; return checkAndAutoRecoverAccessDenied;')(()=>true);f()},legacy);
  assert.equal(await page.locator('#legacy-error').getByText(/正在通过安全本地通道/).count(),1);assert.equal(await page.locator('[data-pi-native-file-error]').getByText('Access denied',{exact:true}).count(),1);
  allowed=true;const before=reads;await page.getByRole('button',{name:/重试|Retry/}).click();await page.getByText('Recovery fixture').waitFor();
  assert.ok(reads>before);assert.deepEqual(errors,[]);result.push({engine,width,retry:true});await page.close();
 }
 if(result.length===4)console.log(JSON.stringify({status:'passed',result}));
}finally{if(browser)await browser.close();server.closeAllConnections();await new Promise(r=>server.close(r))}
