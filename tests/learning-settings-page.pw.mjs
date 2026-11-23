import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import net from 'node:net';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('..',import.meta.url));
const require=createRequire(import.meta.url),{chromium}=require('playwright');
const origin='http://127.0.0.1:31371';
if(origin!=='http://127.0.0.1:31371')throw Error('isolated local test only');
const scratch=fs.mkdtempSync(path.join(os.tmpdir(),'learning-settings-'));
const password=crypto.randomUUID(),errors=[],cases=[];let child,browser,page,log='';
try {
  await new Promise((resolve,reject)=>{const server=net.createServer();server.once('error',reject);server.listen(31371,'127.0.0.1',()=>server.close(resolve));});
  child=spawn(process.execPath,[require.resolve('next/dist/bin/next'),'start','-H','127.0.0.1','-p','31371'],{cwd:root,env:{...process.env,PI_CODING_AGENT_DIR:scratch,PI_AGENT_DIR:scratch,PI_WEB_PASSWORD:password,NEXT_TELEMETRY_DISABLED:'1'},stdio:['ignore','pipe','pipe']});
  child.stdout.on('data',x=>log+=x);child.stderr.on('data',x=>log+=x);
  let ready=false;for(let i=0;i<100;i++){if(child.exitCode!==null)throw Error(log);try{if((await fetch(origin+'/login')).ok){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,250));}assert(ready);
  browser=await chromium.launch({headless:true,args:['--no-sandbox']});
  for(const width of [1280,390]){
    let learningRequests=0;
    const context=await browser.newContext({viewport:{width,height:900},hasTouch:width===390,locale:'zh-CN',serviceWorkers:'block'});
    const token='v1.'+(Math.floor(Date.now()/1000)+3600)+'.'+crypto.randomBytes(16).toString('hex');
    await context.addCookies([{name:'pi_web_session',value:token+'.'+crypto.createHmac('sha256',password).update('pi-web-session:'+token).digest('hex'),url:origin}]);
    await context.addInitScript(()=>{localStorage.setItem('pi-locale','zh-CN');localStorage.setItem('pi-web:settings-navigation',JSON.stringify({section:'learning'}));});
    await context.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url()),p=url.pathname,json=data=>route.fulfill({json:data});
      if(url.origin!==origin)return route.abort('blockedbyclient');
      if(!p.startsWith('/api/')){if(/^\/pi-.*manifest\.json$/.test(p))return json([]);return route.continue();}
      if(p==='/api/learning'){learningRequests++;return route.fulfill({status:403,json:{error:'legacy settings must not load'}})}
      if(!['GET','HEAD'].includes(req.method())&&!['/api/cwd/validate','/api/execution-engines/check'].includes(p))return route.fulfill({status:403,json:{error:'fixture is read-only'}});
      if(p==='/api/execution-engines')return json({defaultEngine:'pi',codex:{enabled:true,url:origin+'/native'}});
      if(p==='/api/execution-engines/connections')return json({registry:{revision:0,connections:[],selectedConnectionId:null}});
      if(p==='/api/execution-engines/check')return json({connected:true,projects:[{cwd:'/isolated'}]});
      if(p==='/api/cwd/validate')return json({valid:true,cwd:'/isolated',exists:true});
      if(p==='/api/sessions')return json({sessions:[]});
      if(p==='/api/project-trust')return json({trusted:true,requiresTrust:false});
      if(p==='/api/agent/running')return json({runningSessionIds:[],completionNotificationSuppressedSessionIds:[],sessionListVersion:1});
      if(p==='/api/worktrees')return json({isGit:false,projectRoot:'/isolated',currentWorktreePath:'/isolated',worktrees:[]});
      if(p==='/api/enhancement-state')return route.fulfill({status:200,headers:{'x-pi-enhancement-state':'absent'}});
      return json({success:true,data:{},skills:[],tools:[],models:[],sessions:[],projects:[]});
    });
    page=await context.newPage();page.setDefaultTimeout(20000);page.on('pageerror',e=>errors.push(e.name));
    await page.goto(origin+'/?engine=pi&cwd=%2Fisolated',{waitUntil:'domcontentloaded'});await page.locator('textarea').last().waitFor();
    const sidebar=page.getByRole('button',{name:/^(显示侧边栏|Show sidebar)$/});if(await sidebar.isVisible())await sidebar.click();
    await page.locator('[data-shortcut-id="general"]').click();const dialog=page.getByRole('dialog').first();await dialog.waitFor();
    assert.equal(await dialog.locator('.settings-section-tab').filter({hasText:'自动复盘'}).count(),0);
    assert.equal(learningRequests,0);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    cases.push({width,legacyNavigationAbsent:true,learningRequests});await context.close();
  }
  assert.deepEqual(errors,[]);console.log(JSON.stringify({status:'passed',cases,errors}));
} catch(error) {console.error(JSON.stringify({error:error.name,ui:await page?.evaluate(()=>document.body.innerText.slice(0,600)).catch(()=>''),errors}));throw error;
} finally {if(browser)await browser.close();if(child&&child.exitCode===null){child.kill('SIGTERM');await new Promise(resolve=>child.once('exit',resolve));}fs.rmSync(scratch,{recursive:true,force:true});}
