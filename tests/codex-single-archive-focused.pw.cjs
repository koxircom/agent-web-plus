'use strict';
// Browser component regression with an isolated fake gateway, never production data.
const assert = require('node:assert/strict');
const path = require('node:path');
const esbuild = require('esbuild');
const { chromium } = require('playwright');
(async () => {
  const root = path.resolve(__dirname, '..');
  const connectionId = 'cc_00000000-0000-4000-8000-000000000001';
  const sessionId = `codex:${connectionId}:00000000-0000-4000-8000-000000000001`;
  const source = { connectionId, registryRevision: 7 };
  const bundle = await esbuild.build({
    stdin: { contents: `import React from 'react'; import {createRoot} from 'react-dom/client'; import {SessionRowMenu} from './components/SessionRowMenu'; const id=${JSON.stringify(sessionId)}; createRoot(document.getElementById('root')).render(<SessionRowMenu id={id} title="测试会话" x={40} y={40} executionEngine="codex" nativePinStateById={new Map([[id,false]])} archiveMetaById={new Map()} onClose={()=>document.body.dataset.closed='yes'} onRename={()=>{}} />);`, loader:'tsx', resolveDir:root },
    nodePaths: (process.env.NODE_PATH || '').split(path.delimiter).filter(Boolean),
    alias: { '@': root }, bundle:true, write:false, format:'iife', platform:'browser',
    define: { 'process.env.NODE_ENV':'"production"' },
  });
  const browser=await chromium.launch({headless:true,...(process.env.CI_BROWSER_PATH?{executablePath:process.env.CI_BROWSER_PATH}:{})});
  const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,locale:'zh-CN'});
  const page=await context.newPage(); let patches=0, piOperations=0; const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await context.route('**/*',async route=>{
    const request=route.request(),u=new URL(request.url());
    if(u.pathname==='/') return route.fulfill({contentType:'text/html',body:`<!doctype html><div id="root"></div><script>window.__PI_ENH_SESSION_ROW_COMMAND__=()=>{window.piCalls=(window.piCalls||0)+1}</script><script>${bundle.outputFiles[0].text}</script>`});
    if(u.pathname==='/api/execution-engines/connections') return route.fulfill({json:{registry:{revision:7,connections:[{id:connectionId,enabled:true}]}}});
    if(u.pathname==='/api/sessions'&&request.method()==='GET') return route.fulfill({json:{sessions:[]}});
    if(u.pathname.startsWith('/api/sessions/')&&request.method()==='PATCH') {
      assert.equal(decodeURIComponent(u.pathname.slice('/api/sessions/'.length)),sessionId);
      assert.deepEqual(request.postDataJSON(),{action:'archive',expectedSource:source}); patches++;
      return route.fulfill({json:{ok:true,accepted:true,source,session:{id:sessionId,archived:true}}});
    }
    if(u.pathname==='/api/models-config'||u.pathname==='/api/archive-operations') piOperations++;
    return route.fulfill({status:404,json:{error:'unexpected fixture request'}});
  });
  try {
    await page.goto('http://fixture.local/');
    await page.locator('[data-action="archive"]').click();
    await page.waitForFunction(()=>document.body.dataset.closed==='yes');
    assert.equal(patches,1); assert.equal(piOperations,0); assert.equal(await page.evaluate(()=>window.piCalls||0),0); assert.deepEqual(errors,[]);
    console.log(JSON.stringify({ok:true,viewport:'390x844 touch',nativeArchivePatch:patches,piManifestWrites:piOperations,fixture:true}));
  } finally { await context.close(); await browser.close(); }
})().catch(error=>{console.error(error.stack||error);process.exitCode=1});
