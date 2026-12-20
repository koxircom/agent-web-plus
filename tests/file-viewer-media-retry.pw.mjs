import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const root=fileURLToPath(new URL('..',import.meta.url));
const require=createRequire(root+'/package.json'),{build}=require('esbuild'),{chromium}=require('playwright');
const bundle=await build({stdin:{resolveDir:root,loader:'tsx',contents:`
import React from 'react';import{createRoot}from'react-dom/client';import{FileViewer}from'./components/FileViewer';import{I18nProvider}from'./hooks/useI18n';
function App(){const params=new URLSearchParams(location.search);const[path,setPath]=React.useState('/fixture/'+(params.get('file')||'photo.png'));const[connection,setConnection]=React.useState('connection-a');window.fixture={setPath,setConnection};return <div style={{height:800}}><FileViewer filePath={path} cwd="/fixture" executionEngine="codex" connectionId={connection} watchEnabled={false}/></div>}
createRoot(document.getElementById('root')).render(<I18nProvider><App/></I18nProvider>);
`},bundle:true,write:false,format:'iife',outdir:'/fixture',loader:{'.css':'empty'},alias:{'@':root},define:{'process.env.NODE_ENV':'"production"'}});
let held=null, mode='deny', meta=[];
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aCXsAAAAASUVORK5CYII=','base64');
const server=createServer((req,res)=>{
 const u=new URL(req.url,'http://fixture');if(u.pathname==='/bundle.js'){res.setHeader('content-type','text/javascript');return res.end(bundle.outputFiles.find(f=>f.path.endsWith('.js')).text)}
 if(u.pathname.startsWith('/api/files/')){
  if(u.searchParams.get('type')==='meta'){meta.push({connection:u.searchParams.get('connectionId'),mode});if(mode==='hold'&&u.searchParams.get('connectionId')==='connection-a'){held=res;return}res.setHeader('content-type','application/json');if(mode==='allow'||u.searchParams.get('connectionId')==='connection-b')return res.end('{"size":1}');res.statusCode=403;return res.end('{"error":"Access denied"}')}
  if(u.pathname.includes('photo.png')){res.setHeader('content-type','image/png');return res.end(png)}
  res.statusCode=404;return res.end();
 }
 res.setHeader('content-type','text/html');return res.end('<!doctype html><html><body><div id="root"></div><script src="/bundle.js"></script></body></html>');
});
let browser;
try{
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+server.address().port;
 browser=await chromium.launch({headless:true,...(process.env.AWP_TEST_CHROMIUM_PATH?{executablePath:process.env.AWP_TEST_CHROMIUM_PATH}:{}),args:['--no-sandbox']});
 const result=[];
 for(const [name,selector] of [['photo.png','img'],['sound.wav','audio'],['movie.mp4','video'],['document.docx',null]]){
  mode='deny';meta=[];const page=await browser.newPage({viewport:{width:390,height:900}});const errors=[];page.on('pageerror',e=>errors.push(e.name));await page.goto(origin+'/?file='+name);
  if(selector){await page.locator(selector).first().waitFor();await page.locator(selector).first().dispatchEvent('error')}
  const error=page.locator('[data-pi-native-file-error="true"]');await error.waitFor({timeout:10000});
  const button=error.getByRole('button',{name:/重试|Retry/});if(!await button.count()){console.log(JSON.stringify({name,missingRetry:true}));process.exitCode=1;await page.close();continue}
  const count=meta.length;await button.click();await page.waitForFunction(()=>document.querySelector('[data-pi-native-file-error]')?.textContent?.includes('Access denied'));assert.ok(meta.length>count);assert.equal(meta.at(-1).connection,'connection-a');assert.deepEqual(errors,[]);result.push({name,retryUsesConnection:true});await page.close();
 }
 mode='deny';meta=[];const page=await browser.newPage({viewport:{width:1280,height:900}});await page.goto(origin+'/?file=document.docx');const error=page.locator('[data-pi-native-file-error="true"]');await error.waitFor();const retry=error.getByRole('button',{name:/重试|Retry/});
 if(await retry.count()){
  mode='hold';await retry.click();await page.waitForFunction(()=>true);for(let i=0;i<50&&!held;i++)await new Promise(r=>setTimeout(r,20));assert.ok(held,'old connection retry reached server');
  mode='allow';await page.evaluate(()=>window.fixture.setConnection('connection-b'));for(let i=0;i<50&&!meta.some(x=>x.connection==='connection-b');i++)await new Promise(r=>setTimeout(r,20));assert.ok(meta.some(x=>x.connection==='connection-b'),'new connection causes a fresh read');
  held.setHeader('content-type','application/json');held.end('{"error":"stale connection error"}');held=null;await page.waitForTimeout(100);assert.equal(await page.getByText('stale connection error',{exact:true}).count(),0);result.push({connectionSwitch:true});
 }else{console.log(JSON.stringify({name:'document.docx',missingConnectionRaceTest:true}));process.exitCode=1}
 await page.close();
 for(const [name,selector] of [['photo.png','img'],['sound.wav','audio'],['movie.mp4','video']]){
  mode='deny';meta=[];held=null;const p=await browser.newPage({viewport:{width:1280,height:900}});await p.goto(origin+'/?file='+name);await p.locator(selector).first().waitFor();await p.locator(selector).first().dispatchEvent('error');const e=p.locator('[data-pi-native-file-error]');await e.waitFor();mode='hold';await e.getByRole('button',{name:/重试|Retry/}).click();for(let i=0;i<50&&!held;i++)await new Promise(r=>setTimeout(r,20));assert.ok(held,'old media retry reached server');mode='allow';await p.evaluate(()=>window.fixture.setConnection('connection-b'));await p.waitForTimeout(50);held.setHeader('content-type','application/json');held.end('{"error":"stale connection error"}');held=null;await p.waitForTimeout(100);assert.equal(await p.getByText('stale connection error',{exact:true}).count(),0);result.push({name,staleResponseIgnored:true});await p.close();
 }
 if(result.length===8)console.log(JSON.stringify({status:'passed',result}));
}finally{if(held)held.end();if(browser)await browser.close();server.closeAllConnections();await new Promise(r=>server.close(r))}
