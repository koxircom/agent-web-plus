import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createJiti } from 'jiti';

const require = createRequire(import.meta.url);
const { build } = require('esbuild');
const { chromium } = require('playwright');
const root = fileURLToPath(new URL('..', import.meta.url));
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'awp-version-isolation-'));
process.env.PI_CODING_AGENT_DIR = home;
const ids = ['legacy', 'cc_11111111-1111-4111-8111-111111111111', 'cc_22222222-2222-4222-8222-222222222222'];
const versions = ['0.167.2', '0.171.0', '0.172.0'];
const servers = [];
const hits = [0, 0, 0];
let delayed = false;
let web, browser;
const originalFetch = globalThis.fetch;
try {
  for (let i = 0; i < ids.length; i++) {
    const server = http.createServer(async (req, res) => {
      res.setHeader('content-type', 'application/json');
      if (req.url === '/api/projects?includeVersion=1') {
        hits[i]++;
        if (i === 1 && delayed) await new Promise(r => setTimeout(r, 350));
        res.end(JSON.stringify({ codexCliInstalledVersion: i === 1 ? null : versions[i], codexCliRunningVersion: versions[i], ...(i === 1 ? {codexCliRunningVersionSource:'server-initialize'} : {}), codexCliRuntimeStatus: 'running', codexCliActivationState: 'current' }));
      } else if (req.url === '/api/auth') res.end(JSON.stringify({authenticated:true,csrf:'test'}));
      else if (req.url === '/api/login') res.end('{}');
      else { res.statusCode=404; res.end('{}'); }
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    servers.push(server);
  }
  const urls = servers.map(s => `http://127.0.0.1:${s.address().port}`);
  fs.writeFileSync(path.join(home, 'execution-engines.json'), JSON.stringify({defaultEngine:'codex',codex:{enabled:true,url:urls[0],username:'',password:''}}), {mode:0o600});
  fs.writeFileSync(path.join(home, 'codex-connections.json'), JSON.stringify({schemaVersion:1,revision:1,selectedConnectionId:ids[1],retiredConnectionIds:[],connections:ids.map((id,i)=>({id,name:`fixture-${i}`,url:urls[i],enabled:true,username:'',password:''}))}), {mode:0o600});
  globalThis.fetch = (input, init) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.startsWith('http://127.0.0.1:')) return originalFetch(input, init);
    return Promise.resolve(new Response(JSON.stringify({tag_name:'rust-v0.173.0',html_url:'https://github.com/openai/codex/releases/tag/rust-v0.173.0'}), {headers:{'content-type':'application/json'}}));
  };
  const jiti = createJiti(import.meta.url, {tsconfigPaths:true, alias:{'server-only':'next/dist/compiled/server-only/empty.js'}});
  const { GET } = await jiti.import('../app/api/codex-update/route.ts');
  const api = async query => GET(new Request(`http://localhost/api/codex-update?${query}`));
  for (let i = 0; i < ids.length; i++) {
    const response = await api(`localOnly=1&connectionId=${ids[i]}`);
    assert.equal(response.status, 200);
    const status = await response.json();
    assert.equal(status.installedVersion, i === 1 ? null : versions[i]);
    assert.equal(status.runningVersion, versions[i]);
    if (i === 1) assert.equal(status.runningVersionSource,'server-initialize');
  }
  assert.equal((await (await api('localOnly=1')).json()).installedVersion, versions[0]);
  assert.equal((await api('localOnly=1&connectionId=invalid')).status, 400);
  assert.deepEqual(hits, [2, 1, 1]);
  const bundle = await build({stdin:{resolveDir:root,loader:'tsx',contents:`
    import React, {useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import {NewSessionBrandHeader} from './components/NewSessionBrandHeader';
    import {I18nProvider} from './hooks/useI18n';
    function Fixture(){ const [id,setId]=useState('${ids[1]}'); return <><button id="a" onClick={()=>setId('${ids[1]}')}>A</button><button id="b" onClick={()=>setId('${ids[2]}')}>B</button><button id="none" onClick={()=>setId(null)}>None</button><NewSessionBrandHeader executionEngine="codex" connectionId={id}/></> }
    createRoot(document.getElementById('root')).render(<I18nProvider initialLocale="zh-CN"><Fixture/></I18nProvider>);
  `},bundle:true,write:false,outfile:'fixture.js',loader:{'.css':'empty'},format:'iife',alias:{'@':root},define:{'process.env.NODE_ENV':'"development"','process.env.NEXT_PUBLIC_APP_VERSION':'"test"','process.env.NEXT_PUBLIC_PI_VERSION':'"test"'}});
  web = http.createServer(async (req,res) => {
    if (req.url === '/bundle.js') {res.setHeader('content-type','text/javascript'); return res.end(bundle.outputFiles[0].text)}
    if (req.url.startsWith('/api/codex-update')) {try {const response=await GET(new Request('http://localhost'+req.url));res.writeHead(response.status,{'content-type':'application/json'});return res.end(await response.text())} catch {res.writeHead(500);return res.end('{}')}}
    res.setHeader('content-type','text/html');res.end('<!doctype html><style>html,body,#root{width:100%;min-height:100%}body{font:16px sans-serif;color:#222}:root{--text:#222;--text-muted:#777}</style><div id="root"></div><script src="/bundle.js"></script>');
  });
  await new Promise(r => web.listen(0,'127.0.0.1',r));
  browser = await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE});
  const page = await browser.newPage(); const errors=[];page.on('pageerror', e => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${web.address().port}`);
  const version = page.locator('[data-pi-element="codex-cli-version"]');
  await version.waitFor({state:'attached',timeout:5000});
  const running = page.locator('[data-pi-element="codex-cli-running-version"]');
  await page.waitForFunction(()=>document.querySelector('[data-pi-element="codex-cli-running-version"]')?.textContent.includes('0.171.0'), null, {timeout:5000});
  assert.match(await version.textContent(), /连接端 CLI 已安装/);
  assert.match(await version.textContent(), /版本暂不可用/);
  assert.match(await running.textContent(), /运行端自报 v0\.171\.0/);
  delayed = true;
  await page.click('#b');
  await page.waitForFunction(()=>document.querySelector('[data-pi-element="codex-cli-version"]')?.textContent.includes('0.172.0'));
  await new Promise(r=>setTimeout(r,500));
  assert.match(await version.textContent(), /0\.172\.0/);
  assert.doesNotMatch(await version.textContent(), /0\.167\.2|0\.171\.0/);
  // Start a delayed A response and switch back before it completes.
  const oldAHits = hits[1]; await page.click('#a');
  for (let n=0; n<20 && hits[1]===oldAHits; n++) await new Promise(r=>setTimeout(r,25));
  assert.ok(hits[1] > oldAHits, 'delayed A request must be in flight');
  await page.click('#b');
  await page.waitForFunction(()=>document.querySelector('[data-pi-element="codex-cli-version"]')?.textContent.includes('0.172.0'));
  await new Promise(r=>setTimeout(r,500));
  assert.match(await version.textContent(), /0\.172\.0/);
  const before = [...hits]; await page.click('#none');
  await page.waitForFunction(()=>document.querySelector('[data-pi-element="codex-cli-version"]')?.textContent.includes('版本暂不可用'));
  await new Promise(r=>setTimeout(r,100)); assert.deepEqual(hits,before);assert.deepEqual(errors,[]);
  console.log('Actual route + real component: three isolated connections, legacy fallback, invalid ID, switch and no-selection passed');
} finally {
  globalThis.fetch=originalFetch;
  if (browser) await browser.close();
  if (web) await new Promise(r=>web.close(r));
  await Promise.all(servers.map(s=>new Promise(r=>s.close(r))));
  fs.rmSync(home,{recursive:true,force:true});
}
