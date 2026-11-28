import {createRequire} from 'node:module';
import {createServer} from 'node:http';
import {mkdtemp, mkdir, readFile, rm} from 'node:fs/promises';
import {join} from 'node:path';
import assert from 'node:assert/strict';
const root=process.cwd(), require=createRequire(join(root,'package.json'));
const {chromium}=require('playwright'), {createJiti}=require('jiti'), {build}=require('esbuild');
await mkdir(join(root,'tmp'),{recursive:true});
const scratch=await mkdtemp(join(root,'tmp','hidden-project-component-'));
process.env.PI_CODING_AGENT_DIR=join(scratch,'agent');await mkdir(process.env.PI_CODING_AGENT_DIR,{recursive:true});
const api=await createJiti(import.meta.url,{tsconfigPaths:true}).import(join(root,'app/api/hidden-projects/route.ts'));
const paths=['/synthetic/projects/hidden-one','/synthetic/projects/hidden-two','/synthetic/output/hidden-three','/synthetic/projects/hidden-one-neighbor','/synthetic/projects/other'];
const fixture=paths.map((cwd,i)=>({id:`fixture-${i}`,path:`/synthetic/history/${i}.jsonl`,cwd,projectRoot:cwd,projectKey:cwd,created:'2026-01-01T00:00:00.000Z',modified:`2026-01-0${i+1}T00:00:00.000Z`,messageCount:1,firstMessage:`fixture-${i}`}));
const built=await build({entryPoints:[join(root,'tests/hidden-project-ui.tsx')],bundle:true,platform:'browser',format:'iife',target:'chrome110',write:false,define:{'process.env.NODE_ENV':'"production"'},banner:{js:'var process={env:{},emit:()=>{}};'}});
const bundle=built.outputFiles[0].contents;
let blocked=0,unexpectedWrites=[],errors=[],browser;
const server=createServer(async(req,res)=>{try{
  const url=new URL(req.url,'http://127.0.0.1:'+server.address().port),json=(data,status=200)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(data))};
  if(url.pathname==='/bundle.js'){res.writeHead(200,{'Content-Type':'text/javascript'});return res.end(bundle)}
  if(!url.pathname.startsWith('/api/')){res.writeHead(200,{'Content-Type':'text/html'});return res.end('<!doctype html><meta charset="utf-8"><div id="app" style="width:360px;height:800px"></div><script src="/bundle.js"></script>')}
  if(url.pathname==='/api/hidden-projects'){
    let body='';for await(const chunk of req)body+=chunk;
    const request=new Request(url,{method:req.method,headers:req.headers,...(body?{body}: {})});
    const response=await (req.method==='GET'?api.GET(request):api.POST(request));
    res.writeHead(response.status,Object.fromEntries(response.headers.entries()));return res.end(await response.text());
  }
  if(req.method!=='GET'&&req.method!=='HEAD'){unexpectedWrites.push(`${req.method} ${url.pathname}`);return json({error:'fixture blocks writes'},403)}
  if(url.pathname==='/api/sessions')return json({sessions:fixture,sessionListVersion:1,runningSessionIds:[]});
  if(url.pathname==='/api/agent/running')return json({runningSessionIds:[],completionNotificationSuppressedSessionIds:[],sessionListVersion:1});
  if(url.pathname==='/api/home')return json({home:'/synthetic'});
  if(url.pathname==='/api/enhancement-state')return json({ok:true,revision:0,state:{workgroups:{},sessionTagsDefinitions:[],sessionTagMappings:{},sessionColors:{},enhancementSettingsByClient:{}}});
  return json({success:true,data:{},skills:[],tools:[],models:[],sessions:[],projects:[]});
}catch(error){res.writeHead(500);res.end(String(error));}});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin=`http://127.0.0.1:${server.address().port}`;
try{
 browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE});
 const context=await browser.newContext({viewport:{width:1280,height:900},locale:'zh-CN',serviceWorkers:'block'});
 await context.addInitScript(()=>localStorage.setItem('pi-locale','zh-CN'));
 await context.route('**/*',route=>{if(new URL(route.request().url()).origin!==origin){blocked++;return route.abort()}return route.continue()});
 const page=await context.newPage();page.on('pageerror',e=>{errors.push(e.message);console.error('browser-error',e.message)});page.on('console',m=>{if(m.type()==='error')console.error('browser-console',m.text().slice(0,500))});
 const picker=page.locator('button[data-current-cwd]').first(), hide=p=>page.getByRole('button',{name:`隐藏: ${p}`,exact:true});
 await page.goto(origin,{waitUntil:'domcontentloaded'});await picker.waitFor({timeout:15000});
 await page.waitForFunction(()=>document.querySelector('button[data-current-cwd]')?.getAttribute('data-current-cwd')==='/synthetic/projects/other',null,{timeout:15000});await picker.click();
 for(const p of paths)await hide(p).waitFor();
 for(const p of paths.slice(0,3)){await hide(p).click();await page.waitForFunction(path=>![...document.querySelectorAll('button[aria-label]')].some(e=>e.getAttribute('aria-label')===`隐藏: ${path}`),p)}
 for(const p of paths.slice(3))assert.equal(await hide(p).count(),1);
 let data=JSON.parse(await readFile(join(scratch,'agent','hidden-projects-v1.json'),'utf8'));assert.deepEqual(data.projects.map(p=>p.root).sort(),paths.slice(0,3).sort());
 const second=await browser.newContext({viewport:{width:1280,height:900},locale:'zh-CN',serviceWorkers:'block'});
 await second.addInitScript(()=>localStorage.setItem('pi-locale','zh-CN'));
 await second.route('**/*',route=>{if(new URL(route.request().url()).origin!==origin){blocked++;return route.abort()}return route.continue()});
 const otherPage=await second.newPage();otherPage.on('pageerror',e=>errors.push(e.message));await otherPage.goto(origin,{waitUntil:'domcontentloaded'});
 const otherPicker=otherPage.locator('button[data-current-cwd]').first();await otherPicker.waitFor();
 await otherPage.waitForFunction(()=>document.querySelector('button[data-current-cwd]')?.getAttribute('data-current-cwd')==='/synthetic/projects/other');await otherPicker.click();
 for(const p of paths.slice(0,3))assert.equal(await otherPage.getByRole('button',{name:`隐藏: ${p}`,exact:true}).count(),0);
 for(const p of paths.slice(3))await otherPage.getByRole('button',{name:`隐藏: ${p}`,exact:true}).waitFor();
 await second.close();
 await page.reload({waitUntil:'domcontentloaded'});await picker.waitFor();await picker.click();
 for(const p of paths.slice(0,3))assert.equal(await hide(p).count(),0);
 for(const p of paths.slice(3))await hide(p).waitFor();
 await page.getByRole('button',{name:'已隐藏的项目 (3)',exact:true}).click();
 for(const p of paths.slice(0,3))await page.getByRole('button',{name:`恢复: ${p}`,exact:true}).waitFor();
 await page.getByRole('button',{name:`恢复: ${paths[0]}`,exact:true}).click();await hide(paths[0]).waitFor();
 await page.reload({waitUntil:'domcontentloaded'});await picker.waitFor();await picker.click();await hide(paths[0]).waitFor();
 for(const p of paths.slice(1,3))assert.equal(await hide(p).count(),0);
 for(const p of paths.slice(3))await hide(p).waitFor();
 data=JSON.parse(await readFile(join(scratch,'agent','hidden-projects-v1.json'),'utf8'));assert.deepEqual(data.projects.map(p=>p.root).sort(),paths.slice(1,3).sort());
 const failed=await browser.newContext({viewport:{width:1280,height:900},locale:'zh-CN',serviceWorkers:'block'});
 await failed.addInitScript(()=>localStorage.setItem('pi-locale','zh-CN'));
 await failed.route('**/api/hidden-projects',route=>route.fulfill({status:500,contentType:'application/json',body:'{"error":"synthetic"}'}));
 const failedPage=await failed.newPage();await failedPage.goto(origin,{waitUntil:'domcontentloaded'});
 const failedPicker=failedPage.locator('button[data-current-cwd]').first();await failedPicker.waitFor();await failedPicker.click();
 await failedPage.getByRole('button',{name:`隐藏: ${paths[4]}`,exact:true}).waitFor();
 await failedPage.locator('[role="alert"]').waitFor();await failed.close();
 assert.deepEqual(unexpectedWrites,[]);assert.equal(blocked,0);assert.deepEqual(errors,[]);
 console.log(JSON.stringify({status:'passed',chromium:browser.version(),scope:'actual React SessionSidebar and real hidden-projects API/store; synthetic session catalogue, CSS omitted',hidden:3,reload:true,secondBrowserContext:true,restore:1,reloadAfterRestore:true,neighborPreserved:true,failedPreferenceShowsProjects:true,externalRequests:blocked,unexpectedWrites,errors}));
 await context.close();
}finally{await browser?.close();await new Promise(resolve=>server.close(resolve));await rm(scratch,{recursive:true,force:true});}
