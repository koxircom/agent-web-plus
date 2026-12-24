import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const bundled = await build({entryPoints:[path.join(root,'tests/history-image-native-ownership.fixture.tsx')],outdir:path.join(root,'.history-image-fixture'),bundle:true,write:false,format:'iife',platform:'browser',alias:{'@':root,'server-only':'next/dist/compiled/server-only/empty.js'},define:{'process.env.NODE_ENV':'"production"'}});
const js=bundled.outputFiles.find(file=>file.path.endsWith('.js')).text,css=bundled.outputFiles.filter(file=>file.path.endsWith('.css')).map(file=>file.text).join('\n');
const server = createServer((req,res)=>{if(req.url==='/bundle.js'){res.writeHead(200,{'content-type':'text/javascript'});return res.end(js);}res.writeHead(200,{'content-type':'text/html'});res.end(`<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style></head><body><div id="root"></div><script src="/bundle.js"></script></body></html>`);});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));

test('history images own hover state, preserve custom titles and honor the preview toggle',async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,args:['--no-sandbox']});
 try {for(const width of [390,768,1280]){
  const context=await browser.newContext({viewport:{width,height:850},locale:'zh-CN'});const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  const ordinary=page.locator('.history-default img'), custom=page.locator('.history-custom img'), tiny=page.locator('.history-tiny img');
  await page.waitForFunction(()=>document.querySelector('.history-default img')?.classList.contains('pi-enh-dblclick-zoomable'));
  assert.equal(await ordinary.getAttribute('title'),'单击全屏预览');assert.equal(await custom.getAttribute('title'),'原始标题');
  await tiny.waitFor();await page.waitForFunction(()=>document.querySelector('.history-tiny img')?.complete);
  assert.equal(await tiny.getAttribute('title'),null);assert.equal(await tiny.evaluate(e=>e.classList.contains('pi-enh-dblclick-zoomable')),false);
  await ordinary.hover();await ordinary.click();
  const gallery=page.getByRole('dialog',{name:'图片预览'});await gallery.waitFor();
  assert.match(await gallery.getByRole('status').first().innerText(),/1.*2/);
  await gallery.getByRole('button',{name:'下一张图片'}).click();
  assert.equal(await gallery.locator('img').getAttribute('alt'),'自定义标题');
  await gallery.getByRole('button',{name:'添加到对话'}).click();await gallery.waitFor({state:'detached'});
  assert.equal(await page.evaluate(()=>window.__HISTORY_IMAGE_FIXTURE__.added().startsWith('data:image/svg+xml')),true);
  assert.equal(await page.evaluate(()=>window.__HISTORY_IMAGE_FIXTURE__.opened()),0,'native message never opens the old DOM viewer');
  await page.locator('.history-other img').click();await gallery.waitFor();
  assert.equal(await gallery.getByRole('button',{name:'下一张图片'}).count(),0,'other message is a separate group');
  await page.evaluate(()=>window.__HISTORY_IMAGE_FIXTURE__.setEnabled(false));await page.waitForFunction(()=>!document.querySelector('.history-default img')?.classList.contains('pi-enh-dblclick-zoomable'));
  await gallery.waitFor({state:'detached'});
  assert.equal(await ordinary.getAttribute('title'),null);assert.equal(await custom.getAttribute('title'),'原始标题');
  await ordinary.click();await page.locator('dialog.image-preview-dialog[open]').waitFor();
  await page.getByRole('button',{name:'关闭',exact:true}).click();
  await page.evaluate(()=>window.__HISTORY_IMAGE_FIXTURE__.setEnabled(true));await page.waitForFunction(()=>document.querySelector('.history-default img')?.getAttribute('title')==='单击全屏预览');
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'preview controls do not create horizontal overflow');
  assert.deepEqual(errors,[]);await context.close();
 }}finally{await browser.close();}
});
test.after(async()=>{await new Promise(resolve=>server.close(resolve));});
