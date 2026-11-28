import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const src = await readFile(path.join(root, 'enhancements/modules/06-chat-view-and-tool-cards.js'), 'utf8');
const marker = src.indexOf('  let lastNativeHistoryUrl = window.location.href;');
const popStart = marker >= 0 ? marker : src.indexOf('  addManagedListener(window, "popstate", () => {');
const popEnd = src.indexOf('  addManagedListener(window, "beforeunload"', popStart);
const wrapStart = src.indexOf('  for (const method of ["pushState", "replaceState"])', popEnd);
const wrapEnd = src.indexOf('\n  // ==========================================', wrapStart);
assert.ok(popStart >= 0 && popEnd > popStart && wrapStart > popEnd && wrapEnd > wrapStart);
const historyScript = `(()=>{
  window.__PI_ENH_NATIVE_STATE_API__=true;window.__navEffects=[];
  const record=name=>(..._args)=>window.__navEffects.push(name);
  const clearHistorySyncWarning=record('warning'),handleSessionSwitchLiveCleanup=record('cleanup'),saveCurrentComposerDraft=record('draft');
  const syncComposerDraftSessionContext=record('draft-context'),syncComposerMarkdownFormat=record('markdown');
  const syncComposerModes=record('modes'),syncComposerQueuePanel=record('queue'),scheduleCurrentSessionMetrics=record('metrics');
  const markProjectCompletionRead=record('read'),syncProjectStatusIndicators=record('indicator'),scheduleTerminalSyncCheck=record('terminal');
  const getCurrentSessionId=()=>new URLSearchParams(location.search).get('session');const getSessionIdFromCurrentUrl=getCurrentSessionId;
  const isPluginEnabled=()=>false,activeCleanups=[];let observedSessionId=getCurrentSessionId();
  const addManagedListener=(target,name,fn)=>target.addEventListener(name,fn);
  ${src.slice(popStart, popEnd)}
  ${src.slice(wrapStart, wrapEnd)}
})();`;
const fixture = await build({ stdin: { resolveDir: root, loader: 'tsx', contents: `
import React, {useRef,useState} from 'react';import {createRoot} from 'react-dom/client';
import {NativeReadonlyImageGallery} from './components/NativeReadonlyImageGallery';
function App(){const [open,setOpen]=useState(false),trigger=useRef(null);return <><button ref={trigger} onClick={()=>setOpen(true)}>打开图库</button>
{open&&<NativeReadonlyImageGallery items={[{src:'/fixture.svg',alt:'fixture'}]} initialIndex={0} triggerRef={trigger} onClose={()=>setOpen(false)}/>}</>}
createRoot(document.getElementById('root')).render(<App/>);` }, bundle: true, write: false, platform: 'browser', format: 'iife',
  jsx: 'automatic', outdir: path.join(root, '.native-gallery-history-owner'), entryNames: 'bundle' });
const js = fixture.outputFiles.find(file => file.path.endsWith('.js')).contents;
const css = fixture.outputFiles.find(file => file.path.endsWith('.css')).contents;
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/fixture.svg') { res.setHeader('content-type', 'image/svg+xml'); return res.end('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="blue"/></svg>'); }
  if (url.pathname === '/bundle.js') { res.setHeader('content-type', 'text/javascript'); return res.end(js); }
  if (url.pathname === '/bundle.css') { res.setHeader('content-type', 'text/css'); return res.end(css); }
  if (url.pathname === '/history.js') { res.setHeader('content-type', 'text/javascript'); return res.end(historyScript); }
  res.setHeader('content-type', 'text/html');res.end('<!doctype html><link rel="stylesheet" href="/bundle.css"><div id="root"></div><script src="/history.js"></script><script src="/bundle.js"></script>');
});
let browser;
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined, args: ['--no-sandbox'] });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage(), errors = []; page.on('pageerror', e => errors.push(e.name));
  await page.goto(`http://127.0.0.1:${server.address().port}/?session=a`);
  const href = page.url();
  await page.getByRole('button', { name: '打开图库' }).click();
  await page.getByRole('dialog').waitFor();
  assert.equal(page.url(), href);
  assert.deepEqual(await page.evaluate(() => window.__navEffects), []);
  await page.goBack(); await page.getByRole('dialog').waitFor({ state: 'detached' });
  assert.equal(page.url(), href);
  assert.deepEqual(await page.evaluate(() => window.__navEffects), []);
  await page.evaluate(() => history.replaceState(null, '', '/?session=b'));
  const effects = await page.evaluate(() => window.__navEffects);
  assert.ok(effects.includes('metrics')); assert.ok(effects.includes('terminal')); assert.deepEqual(errors, []);
  console.log(JSON.stringify({ mobileGallery: true, sameUrlSideEffects: 0, browserBackClosed: true, realNavigationPreserved: true, pageErrors: errors.length }));
  await context.close();
} finally { await browser?.close();server.closeAllConnections();await new Promise(resolve => server.close(resolve)); }
